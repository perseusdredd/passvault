//! RFC 4226 HOTP / RFC 6238 TOTP, otpauth:// parsing, Steam Guard variant.
//! Behaviour mirrors src/core/totp/index.ts (the TS tests' vectors are reused below).
use hmac::{Hmac, Mac};
use percent_encoding::percent_decode_str;
use sha1::Sha1;
use sha2::{Sha256, Sha512};

const B32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEAM: &[u8; 26] = b"23456789BCDFGHJKMNPQRTVWXY";

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Alg { Sha1, Sha256, Sha512 }

#[derive(Debug)]
pub struct Params {
    pub hotp: bool,
    pub secret: String,
    pub alg: Alg,
    pub digits: u32,
    pub period: u64,
    pub counter: u64,
    pub steam: bool,
}

pub fn base32_decode(input: &str) -> Result<Vec<u8>, String> {
    let clean: String = input.chars().filter(|c| !c.is_whitespace() && *c != '-').collect();
    let clean = clean.trim_end_matches('=').to_uppercase();
    let (mut out, mut bits, mut value) = (Vec::new(), 0u32, 0u32);
    for ch in clean.bytes() {
        let idx = B32.iter().position(|&b| b == ch).ok_or("Invalid base32 character")? as u32;
        value = (value << 5) | idx;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((value >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

fn normalize_secret(s: &str) -> Result<String, String> {
    let clean: String = s.chars().filter(|c| !c.is_whitespace() && *c != '-').collect();
    let clean = clean.trim_end_matches('=').to_uppercase();
    base32_decode(&clean)?;
    if clean.is_empty() { return Err("Empty secret".into()); }
    Ok(clean)
}

fn dec(s: &str) -> String { percent_decode_str(&s.replace('+', " ")).decode_utf8_lossy().into_owned() }

pub fn parse(uri: &str) -> Result<Params, String> {
    let t = uri.trim();
    let defaults = |secret: &str| -> Result<Params, String> {
        Ok(Params { hotp: false, secret: normalize_secret(secret)?, alg: Alg::Sha1, digits: 6, period: 30, counter: 0, steam: false })
    };
    if t.get(..8).is_some_and(|p| p.eq_ignore_ascii_case("steam://")) {
        return Ok(Params { digits: 5, steam: true, ..defaults(&t[8..])? });
    }
    if !t.to_lowercase().starts_with("otpauth://") { return defaults(t); }
    let rest = &t["otpauth://".len()..];
    let (head, query) = rest.split_once('?').unwrap_or((rest, ""));
    let (kind, path) = head.split_once('/').unwrap_or((head, ""));
    let hotp = match kind.to_lowercase().as_str() {
        "totp" => false,
        "hotp" => true,
        _ => return Err("Unsupported otpauth type".into()),
    };
    let q = |name: &str| -> Option<String> {
        query.split('&').find_map(|kv| {
            let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
            (dec(k) == name).then(|| dec(v))
        })
    };
    let secret = q("secret").ok_or("Missing secret")?;
    let mut label = dec(path);
    let mut issuer = q("issuer");
    if let Some(i) = label.find(':') {
        let prefix = label[..i].trim().to_string();
        if issuer.is_none() && !prefix.is_empty() { issuer = Some(prefix); }
        label = label[i + 1..].trim().to_string();
    }
    let alg = match q("algorithm").unwrap_or_else(|| "SHA1".into()).to_uppercase().replace('-', "").as_str() {
        "SHA1" => Alg::Sha1,
        "SHA256" => Alg::Sha256,
        "SHA512" => Alg::Sha512,
        _ => return Err("Unsupported algorithm".into()),
    };
    let digits_raw: Option<u32> = match q("digits") {
        Some(d) => Some(d.parse().map_err(|_| "Unsupported digits")?),
        None => None,
    };
    // Only Steam itself, and never when 6-8 digits are asked for (see parseOtpauth in index.ts).
    let steam = q("encoder").is_some_and(|e| e.eq_ignore_ascii_case("steam"))
        || (issuer.as_deref().unwrap_or(&label).trim().eq_ignore_ascii_case("steam") && ![6, 7, 8].contains(&digits_raw.unwrap_or(5)))
        || (digits_raw == Some(5) && format!("{} {label}", issuer.as_deref().unwrap_or("")).to_lowercase().contains("steam"));
    let digits = digits_raw.unwrap_or(if steam { 5 } else { 6 });
    if !steam && ![6, 7, 8].contains(&digits) { return Err("Unsupported digits".into()); }
    let period: u64 = match q("period") {
        Some(p) => p.parse().ok().filter(|&p| p > 0).ok_or("Invalid period")?,
        None => 30,
    };
    let counter: u64 = match q("counter") {
        Some(c) => c.parse().map_err(|_| "Invalid counter")?,
        None => 0,
    };
    Ok(Params { hotp, secret: normalize_secret(&secret)?, alg, digits, period, counter, steam })
}

fn mac<M: Mac + hmac::digest::KeyInit>(key: &[u8], msg: &[u8]) -> Vec<u8> {
    let mut m = <M as Mac>::new_from_slice(key).expect("hmac accepts any key length");
    m.update(msg);
    m.finalize().into_bytes().to_vec()
}

fn hotp_code(p: &Params, counter: u64) -> Result<String, String> {
    let key = base32_decode(&p.secret)?;
    let msg = counter.to_be_bytes();
    let d = match p.alg {
        Alg::Sha1 => mac::<Hmac<Sha1>>(&key, &msg),
        Alg::Sha256 => mac::<Hmac<Sha256>>(&key, &msg),
        Alg::Sha512 => mac::<Hmac<Sha512>>(&key, &msg),
    };
    let o = (d[d.len() - 1] & 0x0f) as usize;
    let bin = (((d[o] & 0x7f) as u32) << 24) | ((d[o + 1] as u32) << 16) | ((d[o + 2] as u32) << 8) | d[o + 3] as u32;
    if p.steam {
        let (mut n, mut out) = (bin, String::new());
        for _ in 0..5 {
            out.push(STEAM[(n % 26) as usize] as char);
            n /= 26;
        }
        return Ok(out);
    }
    Ok(format!("{:0w$}", bin as u64 % 10u64.pow(p.digits), w = p.digits as usize))
}

pub fn now(uri: &str, at_ms: u64) -> Result<(String, u32), String> {
    let p = parse(uri)?;
    let secs = at_ms / 1000;
    let code = if p.hotp { hotp_code(&p, p.counter)? } else { hotp_code(&p, secs / p.period)? };
    Ok((code, (p.period - secs % p.period) as u32))
}

#[cfg(test)]
mod tests {
    use super::*;
    // RFC 6238 appendix B: secret "12345678901234567890" in base32, T=59s
    const S1: &str = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

    #[test]
    fn rfc6238_sha1() {
        let (c, left) = now(&format!("otpauth://totp/x?secret={S1}&digits=8"), 59_000).unwrap();
        assert_eq!(c, "94287082");
        assert_eq!(left, 1);
    }
    #[test]
    fn rfc4226_hotp_vectors() {
        let want = ["755224", "287082", "359152"];
        for (i, w) in want.iter().enumerate() {
            let (c, _) = now(&format!("otpauth://hotp/x?secret={S1}&counter={i}"), 0).unwrap();
            assert_eq!(&c, w);
        }
    }
    #[test]
    fn bare_secret_and_errors() {
        assert_eq!(now(S1, 59_000).unwrap().0, "287082");
        assert!(now("otpauth://totp/x", 0).is_err());
        assert!(now("otpauth://totp/x?secret=!!!", 0).is_err());
        assert!(now(&format!("otpauth://totp/x?secret={S1}&algorithm=MD5"), 0).is_err());
    }
    #[test]
    fn steam_is_five_chars() {
        let (c, _) = now(&format!("otpauth://totp/Steam:me?secret={S1}&issuer=Steam"), 59_000).unwrap();
        assert_eq!(c.len(), 5);
        assert_eq!(now(&format!("steam://{S1}"), 59_000).unwrap().0, c);
        let other = now(&format!("otpauth://totp/SteamGrid:steamfan?secret={S1}&issuer=SteamGrid"), 59_000).unwrap().0;
        assert_eq!(other, now(S1, 59_000).unwrap().0);
    }
}

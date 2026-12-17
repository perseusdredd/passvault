//! PassVault core: portable logic shared by the browser extension (WASM) and the desktop app.
pub mod totp;

use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct TotpNow {
    code: String,
    seconds_left: u32,
}

#[wasm_bindgen]
impl TotpNow {
    #[wasm_bindgen(getter)]
    pub fn code(&self) -> String { self.code.clone() }
    #[wasm_bindgen(getter, js_name = secondsLeft)]
    pub fn seconds_left(&self) -> u32 { self.seconds_left }
}

/// `uri` is an otpauth:// URI or a bare base32 secret. `at_ms` is Unix time in ms.
#[wasm_bindgen(js_name = totpNow)]
pub fn totp_now(uri: &str, at_ms: f64) -> Result<TotpNow, JsError> {
    let (code, seconds_left) = totp::now(uri, at_ms as u64).map_err(|e| JsError::new(&e))?;
    Ok(TotpNow { code, seconds_left })
}

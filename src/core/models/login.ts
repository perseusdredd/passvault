import type { Field, VaultItem } from './item';

const USERNAME_LABELS = new Set(['username', 'user name', 'login', 'email', 'e-mail', 'e-posta', 'kullanıcı adı']);

const PASSWORD_LABEL = /^$|pass(word|wort|e|wd)?\b|\bpwd\b|parola|[sş]ifre|contrase|senha|wachtwoord|has[lł]o|пароль/i;

/**
 * A login's username or password field. Items made here carry the ids 'username' and 'password';
 * imported ones have random ids, so labels and the field kind count too. A hidden field with another label
 * (backup code, PIN) is not the password: it would be typed into the site and overwritten by "update".
 */
export function loginField(it: Pick<VaultItem, 'sections'>, which: 'username' | 'password'): Field | undefined {
  const fields = it.sections.flatMap((s) => s.fields);
  const f = fields.find((x) => x.id === which);
  if (which === 'password') return f ?? fields.find((x) => x.kind === 'password' && PASSWORD_LABEL.test(x.label.trim()));
  const user = f ?? fields.find((x) => USERNAME_LABELS.has(x.label.trim().toLowerCase())) ?? fields.find((x) => x.kind === 'email');
  return user && !user.concealed && user.kind !== 'password' ? user : undefined;
}

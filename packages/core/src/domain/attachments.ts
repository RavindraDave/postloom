/**
 * Attachments on one email may add up to this much. Providers limit a whole
 * email to about 25 MB, and attachments grow by a third when encoded.
 */
export const MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024;

/**
 * Files that must never be attached, whatever the spreadsheet says: keys,
 * passwords and browser or keychain data (PLAN.md §10.4). Checked against
 * the path as typed and the real path (after following shortcuts).
 */
const SENSITIVE_PATHS: RegExp[] = [
  // Folders of keys and credentials.
  /(^|[\\/])\.(ssh|gnupg|aws|azure|kube|docker|password-store)([\\/]|$)/i,
  /(^|[\\/])(Keychains|keyrings|kwalletd|gcloud|GitHub CLI)([\\/]|$)/i,
  /(^|[\\/])\.config[\\/]gh([\\/]|$)/i,
  // Windows' own store of saved passwords and the keys that protect it.
  /[\\/]Microsoft[\\/](Credentials|Protect|Vault)([\\/]|$)/i,
  // Key and credential files.
  /\.(pem|key|p8|p12|pfx|ppk|kdb|kdbx|keychain|keychain-db|keyring|kwl|agilekeychain|opvault|1pux|gpg|asc|jks|keystore|ovpn)$/i,
  /(^|[\\/])id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /(^|[\\/])(\.env(\.[^\\/]*)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.pgpass|pgpass\.conf|\.my\.cnf|\.vault-token|\.htpasswd)$/i,
  /(^|[\\/])((application_default_)?credentials(\.(json|toml|db|xml|ya?ml|ini))?|client_secret[^\\/]*\.json)$/i,
  // What was typed into a command line often includes passwords.
  /(^|[\\/])(\.(bash|zsh|sh|psql|mysql|python|node_repl)_history|ConsoleHost_history\.txt)$/i,
  // Browser profiles: saved passwords and cookies.
  /(^|[\\/])(Login Data[^\\/]*|Cookies|Cookies\.binarycookies|Web Data|Local State|key[34]\.db|logins(-backup)?\.json|signons\.sqlite|cookies\.sqlite)(-(journal|wal))?$/i,
  // Postloom's own data: saved sign-ins and everyone's details.
  /(^|[\\/])postloom[^\\/]*\.sqlite[^\\/]*$/i,
];

/**
 * Whether this is a private file. Windows opens `id_rsa. ` and
 * `key.pem::$DATA` as `id_rsa` and `key.pem`, so the name is also checked
 * without such an ending.
 */
export function isSensitivePath(path: string): boolean {
  // A drive ("C:") keeps its colon; anywhere else on Windows a colon starts a stream's name.
  const plain = path
    .split(/(?=[\\/])/)
    .map((part) =>
      part.replace(/^([\\/]?(?:[a-z]:)?[^:]*):.*$/i, '$1').replace(/(?<=[^\\/. ])[. ]+$/, ''),
    )
    .join('');
  const names = [path, plain];
  return names.some((name) => SENSITIVE_PATHS.some((pattern) => pattern.test(name)));
}

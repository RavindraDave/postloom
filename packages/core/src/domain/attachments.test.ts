import { describe, expect, it } from 'vitest';
import { isSensitivePath } from './attachments';

describe('sensitive files', () => {
  it.each([
    '/home/asha/.ssh/id_rsa',
    'C:\\Users\\Asha\\.ssh\\config',
    '/home/asha/keys/server.pem',
    'D:\\certs\\me.pfx',
    '/Users/asha/Library/Keychains/login.keychain-db',
    '/home/asha/project/.env',
    '/home/asha/project/.env.production',
    'C:\\Users\\Asha\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Login Data',
    '/home/asha/.mozilla/firefox/abc.default/logins.json',
    '/home/asha/.aws/credentials',
    'id_ed25519',
    '/home/asha/.config/gcloud/application_default_credentials.json',
    'C:\\Users\\Asha\\AppData\\Roaming\\gcloud\\access_tokens.db',
    '/home/asha/.config/gh/hosts.yml',
    '/home/asha/.cargo/credentials.toml',
    '/home/asha/.local/share/keyrings/login.keyring',
    '/home/asha/AuthKey_ABC123.p8',
    '/home/asha/old.kdb',
    '/home/asha/.pgpass',
    '/home/asha/.bash_history',
    '/Users/asha/Library/Cookies/Cookies.binarycookies',
    'C:\\Users\\Asha\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Login Data For Account',
    'C:\\Users\\Asha\\AppData\\Local\\Google\\Chrome\\User Data\\Local State',
    'C:\\Users\\Asha\\AppData\\Roaming\\Microsoft\\Credentials\\ABCDEF',
    '/home/asha/.config/Postloom/postloom.sqlite',
    '/home/asha/.config/Postloom/backups/postloom-daily-2026-09-24T09-00-00-000Z.sqlite',
    // Names Windows opens as the private file.
    'D:\\certs\\me.pfx::$DATA',
    'D:\\certs\\me.pem:notes:$DATA',
    'D:\\certs\\me.key. .',
    'C:me.pem::$DATA',
    'C:\\Users\\Asha\\.ssh.\\config',
  ])('blocks %s', (path) => {
    expect(isSensitivePath(path)).toBe(true);
  });

  it.each([
    '/home/asha/Invoices/INV-1001.pdf',
    'C:\\Users\\Asha\\Documents\\Price list 2026.xlsx',
    'invoices/keynote.pdf',
    '/home/asha/photos/environment.jpg',
    'monkey.png',
    'C:\\Users\\Asha\\Documents\\Company history.pdf',
    '../invoices/INV-1.pdf',
    '..\\Credentials of our team.pdf',
    '/home/asha/Meeting 10:30.pdf',
  ])('allows %s', (path) => {
    expect(isSensitivePath(path)).toBe(false);
  });
});

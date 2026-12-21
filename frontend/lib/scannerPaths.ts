/**
 * Paths that only vulnerability scanners and bots request. The site is not WordPress/PHP
 * and has no dotfiles to serve, so these get an immediate 404 from middleware instead of
 * being rendered (a render calls the backend, which wakes the scale-to-zero database).
 *
 * Deliberately conservative: nothing here may match a path a real page, article, product
 * or admin screen could use. `/.well-known/` (ACME, security.txt, etc.) is NOT blocked.
 */
const BLOCKED_PREFIXES = [
  '/wp-', // wp-login.php, wp-admin, wp-content, wp-includes, wp-json
  '/wordpress',
  '/xmlrpc',
  '/.env',
  '/.git',
  '/.svn',
  '/.hg',
  '/.aws',
  '/.ssh',
  '/.vscode',
  '/.ds_store',
  '/cgi-bin',
  '/phpmyadmin',
  '/pma/',
  '/vendor/phpunit',
  '/administrator/', // Joomla
  '/boaform',
  '/actuator',
];

const BLOCKED_EXTENSIONS = /\.(php\d?|phtml|asp|aspx|jsp|cgi|sql|bak|old|orig|swp|ini|log|yml|yaml)$/i;

export function isScannerPath(pathname: string): boolean {
  const p = pathname.toLowerCase();
  if (p.startsWith('/.well-known/')) return false;
  if (BLOCKED_PREFIXES.some((prefix) => p.startsWith(prefix))) return true;
  // Also catches nested probes like /blog/wp-login.php or /site/.env
  if (/\/(wp-[a-z-]+|\.env[\w.-]*|\.git(\/|$))/.test(p)) return true;
  return BLOCKED_EXTENSIONS.test(p);
}

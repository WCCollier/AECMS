import { isScannerPath } from '@/lib/scannerPaths';

describe('isScannerPath', () => {
  it.each([
    '/wp-login.php', '/wp-admin/install.php', '/wp-content/plugins/x', '/wp-json/wp/v2/users',
    '/xmlrpc.php', '/.env', '/.env.local', '/.git/config', '/.aws/credentials',
    '/index.php', '/shell.PHP', '/admin.asp', '/login.jsp', '/backup.sql', '/config.yml',
    '/cgi-bin/test', '/phpmyadmin/', '/blog/wp-login.php', '/site/.env', '/WP-LOGIN.PHP',
    '/vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php', '/actuator/health',
  ])('blocks %s', (p) => expect(isScannerPath(p)).toBe(true));

  it.each([
    '/', '/author', '/shop', '/articles/my-post', '/shop/american-shooter', '/auth/register',
    '/admin/settings', '/api-proxy/pages/nav', '/feed.xml', '/sitemap.xml', '/robots.txt',
    '/.well-known/security.txt', '/wp', '/wpa-guide', '/php-tips', '/about/environment',
    '/articles/dotenv-explained', '/uploads/photo.jpg', '/setup',
  ])('allows %s', (p) => expect(isScannerPath(p)).toBe(false));
});

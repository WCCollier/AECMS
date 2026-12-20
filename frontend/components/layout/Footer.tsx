import { ARTICLES_PATH, PRODUCTS_PATH } from '@/lib/routes';
import Link from 'next/link';
import { buildSocialLinks, type SocialLink } from '@/lib/socialLinks';

async function getSiteIdentity(): Promise<{ title: string; tagline: string }> {
  try {
    const backendUrl = process.env.BACKEND_URL ?? 'http://localhost:4000';
    const res = await fetch(`${backendUrl}/settings-public/general`, {
      next: { revalidate: 300 },
    });
    if (res.ok) {
      const data = await res.json();
      return {
        title: data.site_title ?? 'My Site',
        tagline: data.tagline ?? '',
      };
    }
  } catch { /* fall through */ }
  return { title: 'My Site', tagline: '' };
}

async function getSocialLinks(): Promise<SocialLink[]> {
  try {
    const backendUrl = process.env.BACKEND_URL ?? 'http://localhost:4000';
    const res = await fetch(`${backendUrl}/settings-public/seo`, { next: { revalidate: 300 } });
    if (!res.ok) return [];
    const data = await res.json();
    return buildSocialLinks({
      author_twitter: data['seo.author_twitter'],
      author_youtube: data['seo.author_youtube'],
      author_same_as: data['seo.author_same_as'],
    });
  } catch {
    return [];
  }
}

export async function Footer() {
  const [{ title, tagline }, socialLinks] = await Promise.all([getSiteIdentity(), getSocialLinks()]);
  const currentYear = new Date().getFullYear();
  const footerLink = 'text-muted hover:text-accent transition-colors';

  return (
    <footer className="bg-surface border-t border-border mt-16">
      <div className="container mx-auto px-4 py-12">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
          {/* Brand */}
          <div>
            <h3 className="text-base font-bold mb-3 text-accent">{title}</h3>
            {tagline && (
              <p className="text-muted text-sm leading-relaxed">{tagline}</p>
            )}
            {socialLinks.length > 0 && (
              <ul aria-label="Follow" className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-sm">
                {socialLinks.map((l) => (
                  <li key={l.url}>
                    <a href={l.url} target="_blank" rel="noopener noreferrer me" className={footerLink}>{l.label}</a>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Reading */}
          <div>
            <h4 className="text-sm font-semibold mb-3 text-foreground/80 uppercase tracking-wider">Reading</h4>
            <ul className="space-y-2 text-sm">
              <li><Link href={ARTICLES_PATH} className={footerLink}>Articles</Link></li>
            </ul>
          </div>

          {/* Shop */}
          <div>
            <h4 className="text-sm font-semibold mb-3 text-foreground/80 uppercase tracking-wider">Shop</h4>
            <ul className="space-y-2 text-sm">
              <li><Link href={PRODUCTS_PATH} className={footerLink}>All Products</Link></li>
              <li><Link href="/cart" className={footerLink}>Shopping Cart</Link></li>
            </ul>
          </div>

          {/* Account */}
          <div>
            <h4 className="text-sm font-semibold mb-3 text-foreground/80 uppercase tracking-wider">Account</h4>
            <ul className="space-y-2 text-sm">
              <li><Link href="/auth/login" className={footerLink}>Login</Link></li>
              <li><Link href="/auth/register" className={footerLink}>Register</Link></li>
              <li><Link href="/account/orders" className={footerLink}>Order History</Link></li>
            </ul>
          </div>
        </div>

        <div className="mt-10 pt-6 border-t border-border flex flex-col md:flex-row justify-between items-center gap-4 text-xs text-muted">
          <p>&copy; {currentYear} {title}. All rights reserved.</p>
          <div className="flex gap-6">
            <Link href="/privacy" className={footerLink}>Privacy Policy</Link>
            <Link href="/terms" className={footerLink}>Terms of Service</Link>
          </div>
        </div>
      </div>
    </footer>
  );
}

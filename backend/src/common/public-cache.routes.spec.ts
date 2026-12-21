import { PUBLIC_CACHE_KEY } from './public-cache.interceptor';
import { ArticlesController } from '../articles/articles.controller';
import { ProductsController } from '../products/products.controller';
import { PagesController } from '../pages/pages.controller';
import { TagsController } from '../tags/tags.controller';
import { PublicSettingsController, SettingsController } from '../settings/settings.controller';
import { DomainRoutingController } from '../domain-aliases/domain-routing.controller';
import { CartController } from '../cart/cart.controller';
import { OrdersController } from '../orders/orders.controller';
import { CommentsController } from '../comments/comments.controller';
import { AuthController } from '../auth/auth.controller';
import { PaymentsController } from '../payments/payments.controller';
import { UsersController } from '../users/users.controller';

const ttlOf = (ctrl: any, method?: string): number | undefined =>
  Reflect.getMetadata(PUBLIC_CACHE_KEY, method ? ctrl.prototype[method] : ctrl);

const methods = (ctrl: any) =>
  Object.getOwnPropertyNames(ctrl.prototype).filter((m) => m !== 'constructor' && typeof ctrl.prototype[m] === 'function');

describe('@PublicCache placement', () => {
  it('marks the public read endpoints', () => {
    expect(ttlOf(ArticlesController, 'findAll')).toBe(60);
    expect(ttlOf(ArticlesController, 'findBySlug')).toBe(60);
    expect(ttlOf(ProductsController, 'findAll')).toBe(60);
    expect(ttlOf(ProductsController, 'findBySlug')).toBe(60);
    for (const m of ['getNavItems', 'findByPath', 'findAll', 'findById', 'findBySlug', 'getHierarchy']) {
      expect(ttlOf(PagesController, m)).toBe(60);
    }
    expect(ttlOf(TagsController, 'findAll')).toBe(60);
    expect(ttlOf(PublicSettingsController)).toBe(120);
    expect(ttlOf(DomainRoutingController)).toBe(300);
  });

  it('never marks personalized, authenticated, admin or checkout controllers', () => {
    for (const ctrl of [CartController, OrdersController, CommentsController, AuthController, PaymentsController, UsersController, SettingsController]) {
      expect(ttlOf(ctrl)).toBeUndefined();
      for (const m of methods(ctrl)) expect(ttlOf(ctrl, m)).toBeUndefined();
    }
  });

  it('never marks a write handler', () => {
    for (const ctrl of [ArticlesController, ProductsController, PagesController, TagsController] as any[]) {
      for (const m of methods(ctrl)) {
        const route = Reflect.getMetadata('method', (ctrl.prototype as any)[m]); // 0 = GET in Nest's RequestMethod
        if (ttlOf(ctrl, m) !== undefined) expect(route).toBe(0);
      }
    }
  });
});

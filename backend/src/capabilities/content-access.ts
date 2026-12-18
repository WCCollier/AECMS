/**
 * Who may see unpublished content. A backstage login alone is not enough: it is
 * the capability that opens the drafts (the capability check also requires the
 * backstage session, since all of these are backstage-scoped).
 *
 * `all` sees every author's content; `own` sees published content plus their own.
 */
export const ARTICLE_ACCESS = {
  all: ['article.edit.any', 'article.delete.any', 'article.publish', 'tag.edit'],
  own: ['article.create', 'article.edit.own', 'article.delete.own'],
};

export const PRODUCT_ACCESS = {
  all: ['product.edit', 'product.delete', 'product.publish', 'digital.deliver', 'tag.edit'],
  own: ['product.create', 'product.edit.own', 'product.delete.own'],
};

/** Pages have no author, so there is no "own". */
export const PAGE_ACCESS = ['page.create', 'page.edit', 'page.delete', 'page.publish'];

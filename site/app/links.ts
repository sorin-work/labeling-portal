export const REPO = 'https://github.com/sorin-work/labeling-portal';
export const doc = (path: string) => `${REPO}/blob/main/${path}`;

/**
 * Where the site is served, without a slash at the end, for the picture and
 * the address that other sites show when somebody shares a link. Set
 * `VITE_SITE_URL` when building; without it both are left out.
 */
export const SITE_URL: string = (import.meta.env.VITE_SITE_URL ?? '').replace(/\/+$/, '');

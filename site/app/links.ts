export const REPO = 'https://github.com/sorin-work/labeling-portal';
export const doc = (path: string) => `${REPO}/blob/main/${path}`;

/**
 * Where the site is served, without a slash at the end, for the picture and
 * the address that other sites show when somebody shares a link. Set
 * `VITE_SITE_URL` when building; without it both are left out.
 */
export const SITE_URL: string = (import.meta.env.VITE_SITE_URL ?? '').replace(/\/+$/, '');

/**
 * Where somebody can try the app without installing it: an installation that
 * runs with `PUBLIC_DEMO=true`. Set `VITE_DEMO_URL` when building; without it
 * the page says nothing about one.
 */
export const DEMO_URL: string = (import.meta.env.VITE_DEMO_URL ?? '').replace(/\/+$/, '');

import type { Config } from '@react-router/dev/config';

/** The product site is written to files at build time, so any web host can serve it. */
export default {
  ssr: false,
  prerender: ['/'],
} satisfies Config;

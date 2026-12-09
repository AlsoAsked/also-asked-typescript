import type { NextConfig } from 'next';

const config: NextConfig = {
  experimental: {
    // With a proxy (middleware) configured, Next.js buffers a request body only up to this size, 10 MB by default,
    // and cuts the rest, which fails a webhook's signature. A depth-3 search can be far larger.
    proxyClientMaxBodySize: '1gb',
  },
};

export default config;

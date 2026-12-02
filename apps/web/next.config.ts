import type { NextConfig } from 'next';

const API_URL = process.env.INTERNAL_API_URL ?? 'http://localhost:3001';

const nextConfig: NextConfig = {
  // Playwright and the app open the dev server at 127.0.0.1. Next only allows
  // localhost by default, and a blocked HMR upgrade is not a valid HTTP
  // response, so the browser never finishes booting the page.
  allowedDevOrigins: ['127.0.0.1'],
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${API_URL}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;


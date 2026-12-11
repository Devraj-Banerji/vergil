/** @type {import('next').NextConfig} */
const nextConfig = {
  // readable error traces in production
  productionBrowserSourceMaps: true,
  images: {
    remotePatterns: [{ protocol: "https", hostname: "*.supabase.co" }],
  },
};

export default nextConfig;

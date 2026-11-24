import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "PULLEY_");
  const baseUrl = env.PULLEY_API_BASE_URL;
  const apiKey = env.PULLEY_API_KEY;

  if (!baseUrl || !apiKey) {
    throw new Error("Set PULLEY_API_BASE_URL and PULLEY_API_KEY in .env. See .env.example.");
  }

  return {
    server: {
      port: 5317,
      proxy: {
        "/pulley": {
          target: baseUrl,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/pulley/, ""),
          headers: { "x-api-key": apiKey },
        },
      },
    },
  };
});

import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // Nur Testwerte – keine echten Geheimnisse.
          bindings: {
            TEST_MIGRATIONS: migrations,
            ENVIRONMENT: "test",
            ACCESS_TEAM_DOMAIN: "test-team.cloudflareaccess.com",
            ACCESS_AUD: "test-aud",
            PUBLIC_BASE_URL: "https://go.example.test",
            MAIL_FROM_ADDRESS: "newsletter@news.example.test",
            MAIL_FROM_NAME: "Sonnen Test GmbH",
            SNS_ALLOWED_TOPIC_ARNS: "arn:aws:sns:eu-central-1:123456789012:ses-events",
            UNSUBSCRIBE_SECRET: "test-unsubscribe-secret-0123456789abcdef",
            AWS_ACCESS_KEY_ID: "AKIDTEST",
            AWS_SECRET_ACCESS_KEY: "test-secret",
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/setup.ts"],
    },
  };
});

import { registerOTel } from '@vercel/otel'

export function register() {
  registerOTel({ serviceName: 'github-oidc-app-proxy' })
}

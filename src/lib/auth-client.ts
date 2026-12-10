import { passkeyClient } from '@better-auth/passkey/client'
import { adminClient, emailOTPClient } from 'better-auth/client/plugins'
import { createAuthClient } from 'better-auth/react'

/**
 * Better Auth in the browser: Google, passkey and email/password sign-in,
 * email sign-up, emailed codes (confirming the address, resetting the
 * password), adding a passkey, and sign out. No baseURL, so requests go to the origin the page was loaded
 * from.
 *
 * This only starts flows; it decides nothing about access. Every page, action
 * and API route checks the session on the server (src/lib/session.ts).
 */
export const authClient = createAuthClient({
  plugins: [
    passkeyClient(),
    emailOTPClient(),
    // Exposes authClient.admin.* for the future admin panel. The server checks
    // the caller's role on every one of those endpoints.
    adminClient()
  ]
})

/**
 * Vercel Board (@vercel/board). On a Vercel deploy board() acts as the project with the
 * per-request OIDC token; elsewhere it needs BOARD_TOKEN or a pulled VERCEL_OIDC_TOKEN.
 */
export function boardAvailable(): boolean {
  return Boolean(process.env.BOARD_TOKEN || process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL);
}

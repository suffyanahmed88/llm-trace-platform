/** Liveness of the dashboard itself; the API reports its own health. */
export const GET = () => Response.json({ status: 'ok' });

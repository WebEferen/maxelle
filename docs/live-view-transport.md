# Live view of the person's own computer: how the pictures travel

The first version sends about one sealed picture a second over the account's Supabase Realtime channel, which needed nothing new on either side. At most 170 kB a second is about 0.6 GB an hour, sent once more to each listening device, and it counts against the traffic of the Supabase plan. What follows is the comparison for a faster view, which is not decided. The phone and the computer already agree on who may watch and for what (`packages/core/live.ts`, `packages/runtime/approvals.ts`), and the session on the computer (`packages/control/live.ts`) talks to any transport that can carry the messages of the cloud computer's viewer.

Figures assume about 1 GB per hour of watching (JPEG frames for a phone screen, 3 to 5 a second). That is an estimate, not a measurement. Prices are list prices for Frankfurt read in December 2026.

|                           | WebRTC with TURN                                                                    | Relay on our side (Vercel WebSocket)                                                          | Through the cloud computer's service                          |
| ------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Cost per hour of watching | $0 when direct. Relayed: about $0.05 on Cloudflare, first 1,000 GB a month free     | About $0.25 to $0.35: transfer $0.15 and $0.06 a GB, memory from $0.03 an hour                | About $0.45: 4 GB of memory $0.12, data in and out $0.15 a GB |
| What the service can see  | Addresses, times and sizes. Content is encrypted between the two ends               | Everything, unless we encrypt with a key from the pairing. Then times and sizes               | The same as the relay                                         |
| Behind home routers       | Works. Direct where the routers allow it, otherwise through TURN                    | Works, both sides connect outwards                                                            | Works, both sides connect outwards                            |
| What Expo needs           | `react-native-webrtc` with its config plugin, a development build, no Expo Go       | Nothing new                                                                                   | Nothing new                                                   |
| What else it needs        | A TURN account, short-lived TURN credentials from our service, a way to swap offers | A place where two connections meet: they can land on different instances, so Redis or similar | A relay in the sandbox program                                |
| Who can use it            | Everybody                                                                           | Everybody                                                                                     | Paid plans only, and it uses their cloud computer hours       |

## Recommendation

WebRTC with TURN, carrying the frames on a data channel. It costs next to nothing and the service cannot read the screen without us having to get encryption right ourselves.

Two things to try before committing:

- The computer's end. The web view on macOS and Windows has WebRTC. The one on Linux may not, and then Linux needs a library in the runtime or goes without.
- How often connections need TURN for our users. It only changes the bill.

The relay is the fallback: nothing new on the phone, but it needs sealing end to end, a meeting place and about five times the money. The cloud computer's service is the weakest choice: the most expensive and only for paid plans.

Sources: [Cloudflare TURN](https://developers.cloudflare.com/realtime/turn/faq/), [Vercel WebSockets](https://vercel.com/docs/functions/websockets), [Vercel fra1](https://vercel.com/docs/pricing/regional-pricing/fra1), [Sandbox prices](https://vercel.com/docs/sandbox/pricing), [react-native-webrtc](https://github.com/react-native-webrtc/react-native-webrtc).

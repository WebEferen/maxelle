/** What the runtime tells the app about posting. */
export type SocialState =
  | 'waiting'
  | 'sending'
  | 'sent'
  | 'failed'
  /** The answer was lost. It is never sent again. */
  | 'unknown'
  | 'cancelled'
  | 'missed'
  /** Posting on its own was not allowed. It waits for a click. */
  | 'held';
export interface SocialPost {
  id: string;
  source: string;
  account: string;
  action: 'post' | 'reply' | 'delete';
  parts: string[];
  pictures: { id: string; name: string }[];
  target: string;
  due: string;
  scheduled: boolean;
  state: SocialState;
  sent: string[];
  url: string;
  error: string;
  cost: number;
  automation: string;
  created: string;
}
export interface SocialAuto {
  automation: string;
  perDay: number;
  monthly: number;
  paused: boolean;
  spent: number;
}
export interface SocialView {
  callback: string;
  accounts: { source: string; username: string; name: string }[];
  posts: SocialPost[];
  autos: SocialAuto[];
}

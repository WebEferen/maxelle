import * as core from '@maxelle/core';
import type { Automation, Workspace } from '@maxelle/core';
import type { SocialPost, SocialView } from '@maxelle/integrations/social-types';
import { autoSection, laterForm } from './views/social.js';

interface Host {
  native: boolean;
  request(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<unknown>;
  current(): Workspace;
  commit(change: (state: Workspace) => Workspace): Promise<void>;
  changed(): void;
  modal(title: string, body: string): void;
  close(): void;
}

const words = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/ \(\d+\)$/, '').slice(0, 300);

function isView(value: unknown): value is SocialView {
  const view = value as Partial<SocialView> | null;
  return !!view && [view.accounts, view.posts, view.autos].every(Array.isArray);
}

export class Social {
  view: SocialView | undefined;
  #loading: Promise<void> | undefined;
  #host: Host;
  constructor(host: Host) {
    this.#host = host;
  }

  load(): Promise<void> {
    if (!this.#host.native) return Promise.resolve();
    this.#loading ??= this.#host
      .request('GET', '/v1/social')
      .then((value) => {
        if (!isView(value)) return;
        const before = JSON.stringify(this.view);
        this.view = value;
        if (JSON.stringify(value) !== before) this.#host.changed();
      })
      .catch(() => {})
      .finally(() => (this.#loading = undefined));
    return this.#loading;
  }

  /** The runtime sends what was scheduled. This only shows what became of it. */
  poll(): void {
    if (this.view?.posts.some((post) => post.state === 'waiting' || post.state === 'sending'))
      void this.load();
  }

  post(messageId: string): SocialPost | undefined {
    return this.view?.posts.find((post) => post.id === messageId);
  }

  /** A change an agent prepared for X becomes a card of its own. Others stay as they are. */
  async offer(offer: core.ActOffer, roomId: string): Promise<core.ActOffer> {
    if (offer.kind !== 'change' || !core.xWrites.some((tool) => tool === offer.tool)) return offer;
    await this.load();
    const account = this.view?.accounts.find((entry) => entry.source === offer.service);
    if (!account) return offer;
    const removed =
      offer.tool === 'delete_post'
        ? await this.#host
            .request('POST', '/v1/social/look', {
              source: offer.service,
              target: String(offer.args.post_id ?? ''),
            })
            .then((answer) => String((answer as { text?: unknown }).text ?? ''))
            .catch(() => '')
        : '';
    if (offer.tool === 'delete_post' && !removed) return offer;
    const room = this.#host.current().rooms.find((entry) => entry.id === roomId);
    const made = core.xOfferOf(offer, account.username, room, removed);
    if (!made) return offer;
    const { service, serviceName } = offer;
    return { ...made, service, serviceName, verbs: ['x-post'] };
  }

  #message(roomId: string, id: string) {
    return this.#host
      .current()
      .rooms.find((room) => room.id === roomId)
      ?.messages.find((message) => message.id === id);
  }

  async #record(roomId: string, id: string, post: SocialPost): Promise<void> {
    const act = this.#message(roomId, id)?.act;
    if (!act) return;
    const base = { offer: act.offer, verb: 'x-post' as const };
    const next: core.MessageAct =
      post.state === 'sent'
        ? { ...base, state: 'done', ...(post.url ? { url: post.url } : {}) }
        : post.state === 'waiting' && post.scheduled
          ? { ...base, state: 'done', when: post.due }
          : post.state === 'held'
            ? { offer: act.offer, state: 'asked' }
            : post.state === 'failed' || post.state === 'missed'
              ? { ...base, state: 'failed', error: post.error.slice(0, 300) }
              : { ...base, state: 'working' };
    await this.#host.commit((s) => core.setAct(s, roomId, id, next));
  }

  /** The id of the message is the id of the post, so asking twice posts once. */
  async publish(roomId: string, id: string, when?: string): Promise<void> {
    const act = this.#message(roomId, id)?.act;
    if (!act || act.offer.kind !== 'x' || act.state === 'declined') return;
    const { offer } = act;
    await this.#host.commit((s) =>
      core.setAct(s, roomId, id, { state: 'working', offer, verb: 'x-post' }),
    );
    this.#host.changed();
    try {
      const post = (await this.#host.request('POST', '/v1/social/post', {
        id,
        source: offer.service,
        account: offer.account,
        action: offer.action,
        parts: offer.parts,
        pictures: offer.pictures,
        target: offer.target,
        ...(when ? { when } : {}),
      })) as SocialPost;
      await this.load();
      await this.#record(roomId, id, post);
    } catch (error) {
      await this.#host.commit((s) =>
        core.setAct(s, roomId, id, {
          state: 'failed',
          offer,
          verb: 'x-post',
          error: words(error),
        }),
      );
    }
    this.#host.changed();
  }

  async cancel(id: string, roomId = ''): Promise<void> {
    const post = (await this.#host.request('POST', '/v1/social/cancel', { id })) as SocialPost;
    const act = this.#message(roomId, id)?.act;
    if (post.state === 'cancelled' && act)
      await this.#host.commit((s) =>
        core.setAct(s, roomId, id, { state: 'declined', offer: act.offer }),
      );
    await this.load();
    this.#host.changed();
  }

  later(id: string): void {
    this.#host.modal('Schedule the post', laterForm(id));
  }

  /** Whether the person let this conversation's automation post on its own. */
  onItsOwn(roomId: string): Automation | undefined {
    const item = this.#host.current().automations?.find((entry) => entry.roomId === roomId);
    return this.view?.autos.some((auto) => auto.automation === item?.id && !auto.paused)
      ? item
      : undefined;
  }

  /** After a run by schedule. Returns true when the post went out without a click. */
  async afterRun(item: Automation, roomId: string): Promise<boolean> {
    await this.load();
    if (item.flow || !this.view?.autos.some((auto) => auto.automation === item.id)) return false;
    const room = this.#host.current().rooms.find((entry) => entry.id === roomId);
    const message = room?.messages.at(-1);
    const act = message?.act;
    if (!room || !message || act?.state !== 'asked' || act.offer.kind !== 'x') return false;
    const { offer } = act;
    if (offer.action !== 'post' || offer.pictures.length || offer.missing.length) return false;
    const post = (await this.#host.request('POST', '/v1/social/auto-post', {
      id: message.id,
      automation: item.id,
      instruction: item.instruction,
      source: offer.service,
      account: offer.account,
      parts: offer.parts,
      outside: !core.ownWords(room),
    })) as SocialPost;
    await this.load();
    await this.#record(roomId, message.id, post);
    this.#host.changed();
    return post.state === 'sent';
  }

  section(item: Automation): string {
    return this.view ? autoSection(item, this.view) : '';
  }

  async action(name: string, id: string): Promise<void> {
    if (name === 'social-copy') {
      await navigator.clipboard.writeText(this.view?.callback ?? '');
      return;
    }
    if (name === 'social-cancel') {
      const room = this.#host
        .current()
        .rooms.find((entry) => entry.messages.some((message) => message.id === id));
      return this.cancel(id, room?.id);
    }
    const paused = this.view?.autos.find((auto) => auto.automation === id)?.paused;
    await this.#host.request(
      'POST',
      '/v1/social/auto',
      name === 'social-off' ? { automation: id, off: true } : { automation: id, paused: !paused },
    );
    await this.load();
    this.#host.close();
  }

  async turnOn(id: string, perDay: number, monthly: number): Promise<void> {
    const item = this.#host.current().automations?.find((entry) => entry.id === id);
    const source = this.view?.accounts[0]?.source;
    if (!item || !source) return;
    await this.#host.request('POST', '/v1/social/auto', {
      automation: id,
      instruction: item.instruction,
      source,
      perDay,
      monthly,
    });
    await this.load();
    this.#host.close();
  }

  async removed(id: string): Promise<void> {
    if (this.view?.autos.some((auto) => auto.automation === id))
      await this.#host.request('POST', '/v1/social/auto', { automation: id, off: true });
  }
}

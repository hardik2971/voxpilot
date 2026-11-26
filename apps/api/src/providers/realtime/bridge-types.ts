export interface ToolResult {
  output: unknown;
  /** 'respond' asks the engine to continue speaking (e.g. confirm a booking); 'none' when the call is ending/transferring. */
  followUp: 'respond' | 'none';
}

export interface BridgeHandlers {
  onCallerText(text: string): void | Promise<void>;
  onAgentText(text: string): void | Promise<void>;
  onTool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  onError?(message: string): void;
  /** Engine socket closed (normal end, provider error, or our own close()). */
  onClose?(reason: string): void;
}

/** One realtime engine session attached to a call. */
export interface EngineBridge {
  start(): Promise<void>;
  pushCallerAudio(b64: string): void;
  /** Milliseconds of agent audio already sent to the caller that has not finished playing yet. */
  playbackRemainingMs(): number;
  close(): void;
}

/** Tracks how much synthesized audio is queued on the phone leg (for barge-in truncation and graceful hangups). */
export class PlaybackClock {
  private queueEndsAt = 0;
  itemId: string | null = null;
  itemSentMs = 0;

  push(itemId: string | null, ms: number, now = Date.now()) {
    if (itemId !== this.itemId) {
      this.itemId = itemId;
      this.itemSentMs = 0;
    }
    this.itemSentMs += ms;
    this.queueEndsAt = Math.max(now, this.queueEndsAt) + ms;
  }
  remaining(now = Date.now()) {
    return Math.max(0, this.queueEndsAt - now);
  }
  /** Audio of the current item the caller actually heard before interrupting. */
  playedOfItem(now = Date.now()) {
    return Math.max(0, this.itemSentMs - this.remaining(now));
  }
  reset(now = Date.now()) {
    this.queueEndsAt = now;
  }
}

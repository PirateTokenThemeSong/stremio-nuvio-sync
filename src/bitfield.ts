// Stremio keeps watched episodes of a series as one string on its library item:
//
//   "<anchorVideoId>:<anchorLength>:<base64(zlib(bits))>"
//
// Bit i is set when the i-th video is watched, videos ordered by season, episode, release date.
// The anchor is the last watched video and its 1-based position, used to realign the bits when a
// series gains or loses episodes. Video ids may contain ":", so the string is parsed from the right.
//
// Port of stremio-core's stremio-watched-bitfield crate.

import { deflateSync, inflateSync } from 'node:zlib';

export interface CinemetaVideo {
  id: string;
  season?: number;
  episode?: number;
  released?: string;
}

export function orderVideoIds(videos: readonly CinemetaVideo[]): string[] {
  const num = (n: number | undefined) => (n === undefined || n === null ? -Infinity : n);
  const hasInfo = (v: CinemetaVideo) =>
    v.season !== undefined && v.season !== null && v.episode !== undefined && v.episode !== null;
  const released = (v: CinemetaVideo) => (v.released ? Date.parse(v.released) : -Infinity);
  return [...videos]
    .sort((a, b) => {
      const sa = hasInfo(a) ? num(a.season) : -Infinity;
      const sb = hasInfo(b) ? num(b.season) : -Infinity;
      if (sa !== sb) return sa < sb ? -1 : 1;
      const ea = hasInfo(a) ? num(a.episode) : -Infinity;
      const eb = hasInfo(b) ? num(b.episode) : -Infinity;
      if (ea !== eb) return ea < eb ? -1 : 1;
      const ra = released(a);
      const rb = released(b);
      return ra === rb ? 0 : ra < rb ? -1 : 1;
    })
    .map(v => v.id);
}

export class WatchedBitField {
  readonly videoIds: string[];
  private bits: Uint8Array;

  private constructor(videoIds: string[], bits: Uint8Array) {
    this.videoIds = videoIds;
    this.bits = bits;
  }

  static empty(videoIds: string[]): WatchedBitField {
    return new WatchedBitField(videoIds, new Uint8Array(Math.ceil(videoIds.length / 8)));
  }

  /** Decodes Stremio's string against the series' current video list. Unreadable → empty. */
  static tryParse(serialized: string | null | undefined, videoIds: string[]): WatchedBitField | undefined {
    const out = WatchedBitField.empty(videoIds);
    if (!serialized) return out;
    const parts = serialized.split(':');
    if (parts.length < 3) return undefined;
    const encoded = parts.pop()!;
    const anchorLength = Number.parseInt(parts.pop()!, 10);
    const anchorVideo = parts.join(':');
    let old: Uint8Array;
    try {
      old = new Uint8Array(inflateSync(Buffer.from(encoded, 'base64')));
    } catch {
      return undefined;
    }
    const oldLength = old.length * 8;
    const anchorIdx = videoIds.indexOf(anchorVideo);
    if (anchorIdx === -1 || !Number.isFinite(anchorLength)) return undefined;
    const offset = anchorLength - anchorIdx - 1;
    for (let i = 0; i < videoIds.length; i++) {
      const prev = i + offset;
      if (prev >= 0 && prev < oldLength && ((old[prev >> 3]! >> (prev & 7)) & 1) === 1) out.set(i, true);
    }
    return out;
  }

  get(i: number): boolean {
    return i >= 0 && i < this.videoIds.length && ((this.bits[i >> 3]! >> (i & 7)) & 1) === 1;
  }

  set(i: number, value: boolean): void {
    if (i < 0) return;
    const byte = i >> 3;
    if (byte >= this.bits.length) {
      const grown = new Uint8Array(byte + 1);
      grown.set(this.bits);
      this.bits = grown;
    }
    if (value) this.bits[byte]! |= 1 << (i & 7);
    else this.bits[byte]! &= ~(1 << (i & 7));
  }

  setVideo(id: string, value: boolean): boolean {
    const i = this.videoIds.indexOf(id);
    if (i === -1 || this.get(i) === value) return false;
    this.set(i, value);
    return true;
  }

  watchedVideoIds(): string[] {
    return this.videoIds.filter((_, i) => this.get(i));
  }

  toString(): string {
    let last = -1;
    for (let i = this.videoIds.length - 1; i >= 0; i--) {
      if (this.get(i)) {
        last = i;
        break;
      }
    }
    const lastIdx = last === -1 ? 0 : last;
    const anchor = this.videoIds[lastIdx] ?? 'undefined';
    return `${anchor}:${lastIdx + 1}:${deflateSync(Buffer.from(this.bits), { level: 6 }).toString('base64')}`;
  }
}

import { describe, expect, test } from 'bun:test';
import { orderVideoIds, WatchedBitField } from '../src/bitfield.ts';

const videos = [
  { id: 'tt1:1:1', season: 1, episode: 1, released: '2020-01-01T00:00:00.000Z' },
  { id: 'tt1:1:2', season: 1, episode: 2, released: '2020-01-08T00:00:00.000Z' },
  { id: 'tt1:2:1', season: 2, episode: 1, released: '2021-01-01T00:00:00.000Z' },
  { id: 'tt1:specials:1', released: '2019-01-01T00:00:00.000Z' },
];

describe('watched bitfield', () => {
  test('orders specials before numbered seasons', () => {
    expect(orderVideoIds(videos)).toEqual(['tt1:specials:1', 'tt1:1:1', 'tt1:1:2', 'tt1:2:1']);
  });

  test('serialises and reads back the same episodes', () => {
    const order = orderVideoIds(videos);
    const bf = WatchedBitField.empty(order);
    bf.setVideo('tt1:1:1', true);
    bf.setVideo('tt1:2:1', true);
    const parsed = WatchedBitField.tryParse(bf.toString(), order);
    expect(parsed?.watchedVideoIds()).toEqual(['tt1:1:1', 'tt1:2:1']);
  });

  test('realigns bits when a new episode is inserted before the anchor', () => {
    const before = ['tt1:1:1', 'tt1:1:2', 'tt1:2:1'];
    const bf = WatchedBitField.empty(before);
    bf.setVideo('tt1:1:2', true);
    bf.setVideo('tt1:2:1', true);

    const after = ['tt1:1:0', ...before];
    const parsed = WatchedBitField.tryParse(bf.toString(), after);
    expect(parsed?.watchedVideoIds()).toEqual(['tt1:1:2', 'tt1:2:1']);
  });

  test('an unreadable string is reported instead of silently emptied', () => {
    expect(WatchedBitField.tryParse('garbage', ['tt1:1:1'])).toBeUndefined();
    expect(WatchedBitField.tryParse('tt1:1:1:1:not-base64', ['tt1:1:1'])).toBeUndefined();
    expect(WatchedBitField.tryParse(null, ['tt1:1:1'])?.watchedVideoIds()).toEqual([]);
  });

  test('unknown episodes are ignored when writing', () => {
    const bf = WatchedBitField.empty(['tt1:1:1']);
    expect(bf.setVideo('tt1:9:9', true)).toBe(false);
    expect(bf.watchedVideoIds()).toEqual([]);
  });
});

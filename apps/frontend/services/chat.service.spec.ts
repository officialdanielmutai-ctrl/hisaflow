import { describe, expect, it } from 'vitest';
import {
  chatAvatarColour,
  chatDisplayName,
  chatInitials,
  getChatStreamUrl,
} from './chat.service';

describe('chat display helpers', () => {
  it('names a channel by its name and a DM by the other member', () => {
    expect(
      chatDisplayName({ type: 'CHANNEL', name: 'general', dmMembers: [] }, 'me'),
    ).toBe('general');
    expect(
      chatDisplayName(
        {
          type: 'DM',
          name: null,
          dmMembers: [
            { userId: 'me', name: 'Me' },
            { userId: 'u2', name: 'Jane Wanjiku' },
          ],
        },
        'me',
      ),
    ).toBe('Jane Wanjiku');
  });

  it('summarises a group DM with a +N suffix', () => {
    const members = ['A', 'B', 'C', 'D', 'E'].map((name, i) => ({
      userId: `u${i}`,
      name,
    }));
    expect(
      chatDisplayName({ type: 'GROUP_DM', name: null, dmMembers: members }, 'u0'),
    ).toBe('B, C, D +1');
  });

  it('derives stable initials and a stable avatar colour', () => {
    expect(chatInitials('Jane Wanjiku')).toBe('JW');
    expect(chatInitials('')).toBe('?');
    expect(chatAvatarColour('user_1')).toBe(chatAvatarColour('user_1'));
  });

  it('builds the API-host fetch stream URL with the resume cursor', () => {
    expect(getChatStreamUrl(42)).toMatch(/\/chat\/stream\?sinceId=42$/);
  });
});

# Team Chat — Accessibility Pass (Layer 9, ongoing)

_Last updated: 2026-12-24. Honest record of what is done and what a full device/
screen-reader audit still needs to cover._

## Done

- **Semantic controls:** chat actions are real `<button>` elements; inputs have
  `aria-label`s (message, thread reply, search, filter public channels, attach
  photo, link a record, chat actions, etc.). Dialogs are `role="dialog"`
  `aria-modal="true"` with an `aria-labelledby`/`aria-label` and a close button.
- **Unread/mention state:** unread counts and mention counts are rendered as
  text in the chat list (not colour-only); the badge shows count; the conversation
  title is a heading; `aria-pressed` is used on section-filter / activity toggles.
- **Keyboard basics:** buttons are natively focusable and reachable by Tab; the
  composer sends on Enter (Shift+Enter inserts a newline); thread/details panels
  have close buttons; Escape/modal close is available via the close button.
  The settings modal has explicit Cancel/Save.
- **Live regions (round 7):** the message list is `role="log"` with
  `aria-live="polite"` and `aria-relevant="additions"`; the typing indicator
  paragraph is `aria-live="polite"`.
- **Reduced motion:** the app-wide theme directive and reduced-motion media
  query apply to the shared transitions; chat uses only short default
  transitions and no autoplay animation.
- **Theme tokens only:** chat colours come from `--color-*` theme variables, so
  light/dark and the org theme palette are respected.
- **Readable text:** message text uses the app font stack and system zoom; a
  long message wraps (`break-words`), and the page scrolls normally at 200% zoom
  (no fixed-height clipping outside the message scroller).
- **Attachment alt text:** images use the file name as `alt`.

## Still to do

- **Touch targets (round 8):** the primary chat controls are now `h-11 w-11`
  = 44 px — header activity/new channel/new DM, back, chat details, composer
  mention/attach/link/send, thread close/send, details close, modal closes.
  Still small: the per-message action bar (12 px icons with tiny padding),
  reaction chips, section/settings chips and some modal member checkboxes —
  enlarging those hit areas is still pending.
- **Focus order / focus trap (round 10):** the new-chat and notification-
  preferences dialogs use `useDialogFocus` — focus moves to the first control on
  open, Tab / Shift+Tab wrap inside, Escape closes, and focus returns to the
  opener when the dialog closes. Unit test: `hooks/useDialogFocus.spec.tsx`.
  Other controls rely on natural Tab order; a full keyboard walkthrough on a
  device is still recommended.
- **Screen-reader testing on Android TalkBack / iOS VoiceOver** has not been
  done on a device; only labels/roles were reviewed in code.
- **Contrast audit** of muted text (`--color-text-muted`) on theme surfaces
  (light/dark/org themes) is pending a tool-based check.
- **Long-list virtualisation + 1,000-message scroll / 95% <1 s delivery** still
  need the load test and a real mid-range Android device measurement.
- **Message action bar touch access:** actions are always rendered (not
  hover-only) so touch users can reach them, but the icons are small (12 px)
  with 1–2 px padding; enlarging hit areas is part of the touch-target pass.

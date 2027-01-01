/**
 * Whether a key press belongs to an input method (Japanese, Chinese, Korean…) that's still composing: Enter then
 * confirms the candidate and must not send the message. Safari says so only with the old keyCode 229.
 */
export const isComposingKey = (e: {
  isComposing?: boolean;
  keyCode?: number;
}) => e.isComposing === true || e.keyCode === 229;

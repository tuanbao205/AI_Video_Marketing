/** Keep image and translation requests small so one slow Gemini call does not stall a whole storyboard. */
export const VISION_IMAGES_PER_REQUEST = 3;
export const TRANSLATION_LINES_PER_REQUEST = 7; // One Muse prompt per request; avoid heavy 14-line translations.

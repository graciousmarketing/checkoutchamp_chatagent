/**
 * Gracious Marketing brand, shared by every site. Change a colour here and both agents follow on their next deploy.
 * Any value can still be overridden per deployment with the matching WIDGET_* environment variable (see .env.example).
 */
export const BRAND = {
  name: 'Gracious Marketing',
  navy: '#111B27',        // main dark: header, text, launcher tile, voice stage
  navyDeep: '#0A111A',
  navyLift: '#22374F',    // second stop of the voice stage gradient
  orange: '#F36B18',      // main accent: buttons, links, the voice ring
  orangeGlow: '#FFB15C',  // second stop of the voice ring gradient
  blue: '#4F86C6',        // the M of the GM mark
  ink: '#111B27',
  mist: '#F3F5F8',        // assistant bubbles
  font: 'Inter',
  headingFont: 'Inter',
  /** Served by this app. Set WIDGET_LOGO_URL to use the exact logo file from your website instead. */
  logoPath: '/brand/gm-round.webp',       // round logo: chat button and voice screen
  logoFallbackPath: '/brand/gm-round.png',
  wideLogoPath: '/brand/gm-logo.png',      // full "Gracious Marketing" logo: widget header, admin page and status page
  avatarPath: '/brand/gm-mark.png',        // GM monogram on a white circle: next to the assistant's messages
} as const

/** The widget's look, in the widget's own config names. */
export const BRAND_THEME = {
  font: BRAND.font,
  headingFont: BRAND.headingFont,
  subFont: BRAND.font,
  titleCase: 'none',
  topbarColor: BRAND.navy,
  titleColor: '#FFFFFF',
  subtitleColor: '#C9D3E0',
  accent: BRAND.orange,
  userBubbleColor: BRAND.orange,
  assistantBubbleColor: BRAND.mist,
  textColor: BRAND.ink,
  sendButtonColor: BRAND.orange,
  sendIconColor: '#FFFFFF',
  micColor: BRAND.navy,
  logoBgColor: BRAND.navy,
  logoColor: BRAND.orange,
  launcherBg: 'none',          // the round logo is the chat button by itself
  logoTint: 'none',            // keep the mark's own two colours
  closeButtonColor: BRAND.orange,
  startBgColor: '#FFF4EC',     // the warm peach of the website's hero
  // Voice mode: a navy gradient stage and an orange-to-amber gradient ring
  voiceStageColor: BRAND.navy,
  voiceStageColor2: BRAND.navyLift,
  voiceRingColor: BRAND.orange,
  voiceRingColor2: BRAND.orangeGlow,
  voiceDiscColor: 'none',
  bubbleShadow: 'off',
} as const

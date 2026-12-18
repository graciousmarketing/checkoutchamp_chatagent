import { BRAND, BRAND_THEME } from './brand'
import { tintFilter } from './css-tint'
import { currentSite } from './site'

const env = (k: string, d = '') => (process.env[k] ?? '').trim() || d
const bool = (k: string, d = true) => { const v = env(k).toLowerCase(); return v === '' ? d : !['false', '0', 'no', 'off'].includes(v) }
const num = (k: string, d: number) => { const n = Number(env(k)); return Number.isFinite(n) && n > 0 ? n : d }

export const WIDGET_PHRASES = {
  confirmation: 'Thank you! Your request has been sent to our team. We will be in touch soon.',
  declined: 'No problem. Feel free to keep talking.',
} as const
export type SpeakPhrase = 'greeting' | keyof typeof WIDGET_PHRASES

export const VOICE_MODE_INSTRUCTION =
  'The visitor is talking with you out loud in voice mode, and your reply will be spoken. Reply in short, natural spoken sentences. Do not use markdown, lists, links or emojis. ' +
  'Their words come from speech recognition. Spoken email addresses are converted to normal addresses where possible; if an email still looks incomplete or wrong, ' +
  'read it back spelled out ("j, a, n, e, at gmail dot com") and ask them to confirm, or suggest they type it in the chat box.'

export function greetingToSpeech(html: string) {
  return html.replace(/<br\s*\/?>/gi, ' ').replace(/<\/(p|div|li)>/gi, ' ').replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim()
}
const agentName = (title: string) => { const t = title.trim(); return !t ? 'Assistant' : t === t.toUpperCase() ? t.charAt(0) + t.slice(1).toLowerCase() : t }

export const AZURE_REGION_RE = /^[a-z][a-z0-9]{2,30}$/
// e.g. en-US-AvaMultilingualNeural, en-GB-SoniaNeural, en-US-Ava:DragonHDLatestNeural
export const AZURE_VOICE_RE = /^[a-z]{2,3}-[A-Za-z0-9]{2,8}(-[A-Za-z0-9]{2,8})?-[A-Za-z0-9:]{2,60}Neural$/
export const PUBLIC_KEY_RE = /^pk_[A-Za-z0-9_-]{10,40}$/

function voiceProvider(): 'browser' | 'elevenlabs' | 'azure' {
  const v = env('VOICE_PROVIDER', 'browser').toLowerCase()
  return v === 'elevenlabs' || v === 'azure' ? v : 'browser'
}

export function settings() {
  const site = currentSite()
  return {
    site,
    widgetKey: env('WIDGET_KEY'),
    businessName: env('BUSINESS_NAME', site.businessName),
    llmModel: env('LLM_MODEL', 'claude-haiku-5-5'),
    maxTokens: num('LLM_MAX_TOKENS', 400),
    ttsModel: env('TTS_MODEL', 'eleven_flash_v2_5'),
    sttModel: env('STT_MODEL', 'scribe_v2'),
    sttLanguage: env('STT_LANGUAGE'),
    ttsVoice: env('ELEVENLABS_VOICE_ID'),
    // browser (default, free): the visitor's own browser listens and speaks; no voice API is called.
    // azure: natural Microsoft neural voice speaks (free F0 tier available); the browser still listens, for free.
    // elevenlabs: premium server voice and server speech-to-text.
    // With azure or elevenlabs, the browser voice still takes over whenever the server voice is slow or fails.
    voiceProvider: voiceProvider(),
    azureRegion: env('AZURE_SPEECH_REGION').toLowerCase().replace(/\s+/g, ''),
    azureVoice: env('AZURE_VOICE', 'en-US-AvaMultilingualNeural'),
    ttsTimeoutMs: Math.min(15000, Math.max(1500, num('TTS_TIMEOUT_MS', 3000))),
    rateLimit: num('RATE_LIMIT_PER_MINUTE', 20),
    leadMode: (env('LEAD_MODE', site.leadMode) === 'support' ? 'support' : 'sales') as 'sales' | 'support',
    // The site's own domains, plus any extra hosts (staging, www) listed in ALLOWED_DOMAINS.
    allowedDomains: [...new Set([...site.embedDomains, ...env('ALLOWED_DOMAINS').split(/[\s,;]+/)]
      .map((d) => d.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0].replace(/:\d+$/, '')).filter(Boolean))],
    greeting: env('WIDGET_GREETING', site.widget.greeting),
    voiceEnabled: bool('VOICE_ENABLED'),
    chatEnabled: bool('CHAT_ENABLED'),
  }
}

/** The exact public config object the widget script reads (same shape as the dashboard platform's /config endpoint). */
/** True only when a server voice (ElevenLabs or Azure) is chosen AND fully configured. */
export function serverVoiceReady(): boolean {
  const s = settings()
  if (s.voiceProvider === 'azure') return !!(process.env.AZURE_SPEECH_KEY ?? '').trim() && AZURE_REGION_RE.test(s.azureRegion) && AZURE_VOICE_RE.test(s.azureVoice)
  return s.voiceProvider === 'elevenlabs' && !!(process.env.ELEVENLABS_API_KEY ?? '').trim() && /^[A-Za-z0-9]{10,40}$/.test(s.ttsVoice.trim())
}

/** True only when the server can transcribe speech (ElevenLabs). Azure speaks only; the browser listens. */
export function serverSttReady(): boolean {
  return settings().voiceProvider === 'elevenlabs' && serverVoiceReady()
}

const hexOrNone = (v: string) => (/^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toUpperCase() : '')

/** baseUrl = this app's public origin, so the logo resolves on the website's pages too. */
export function publicConfig(baseUrl = '') {
  const s = settings()
  const w = s.site.widget, T = BRAND_THEME
  const title = env('WIDGET_TITLE', w.title)
  const origin = env('PUBLIC_APP_URL', baseUrl).replace(/\/+$/, '')
  const logoFallbackUrl = `${origin}${BRAND.logoFallbackPath}`
  const logoUrl = env('WIDGET_LOGO_URL', `${origin}${BRAND.logoPath}`)
  const tint = hexOrNone(env('WIDGET_LOGO_TINT', T.logoTint))
  return {
    title,
    agentName: env('WIDGET_AGENT_NAME') || agentName(title),
    subtitle: env('WIDGET_SUBTITLE', w.subtitle),
    greeting: s.greeting,
    guideText: env('WIDGET_GUIDE_TEXT', 'Would you like to converse in<br>Chat or Voice mode?'),
    accent: env('WIDGET_ACCENT_COLOR', T.accent),
    position: env('WIDGET_POSITION', 'right') === 'left' ? 'left' : 'right',
    font: env('WIDGET_FONT', T.font),
    headingFont: env('WIDGET_HEADING_FONT', T.headingFont),
    subFont: env('WIDGET_SUBTITLE_FONT', T.subFont),
    titleCase: env('WIDGET_TITLE_CASE', T.titleCase) === 'uppercase' ? 'uppercase' : 'none',
    titleColor: env('WIDGET_TITLE_COLOR', T.titleColor),
    topbarColor: env('WIDGET_TOPBAR_COLOR', T.topbarColor),
    userBubbleColor: env('WIDGET_USER_BUBBLE_COLOR', T.userBubbleColor),
    assistantBubbleColor: env('WIDGET_ASSISTANT_BUBBLE_COLOR', T.assistantBubbleColor),
    textColor: env('WIDGET_TEXT_COLOR', T.textColor),
    logoUrl,
    logoFallbackUrl,
    headerLogoUrl: env('WIDGET_HEADER_LOGO_URL', `${origin}${BRAND.wideLogoPath}`),   // full logo on a white chip in the widget header
    avatarUrl: env('WIDGET_AVATAR_URL', `${origin}${BRAND.avatarPath}`),             // GM monogram next to the assistant's messages
    logoPlain: true, // the logo is shown exactly as provided: transparent, uncropped, no tile behind it
    poweredByName: env('WIDGET_POWERED_BY_NAME', BRAND.name),
    poweredByUrl: env('WIDGET_POWERED_BY_URL', s.site.siteUrl),
    contactTeam: env('WIDGET_CONTACT_TEAM', w.contactTeam),
    // Voice screen: ring of bars that moves with the voice around the logo, on a gradient stage, in gradient colours
    voiceAnimation: env('WIDGET_VOICE_ANIMATION', 'volt') === 'classic' ? 'classic' : 'volt',
    voiceStageColor: env('WIDGET_VOICE_STAGE_COLOR', T.voiceStageColor),
    voiceStageColor2: hexOrNone(env('WIDGET_VOICE_STAGE_COLOR_2', T.voiceStageColor2)), // none = a flat stage
    voiceRingColor: env('WIDGET_VOICE_RING_COLOR', T.voiceRingColor),
    voiceRingColor2: hexOrNone(env('WIDGET_VOICE_RING_COLOR_2', T.voiceRingColor2)),    // none = a single-colour ring
    voiceRingSolid: env('WIDGET_VOICE_RING_STYLE', 'solid') !== 'soft', // solid = bars in exactly these colours; soft = translucent bars with a glow
    voiceDiscColor: env('WIDGET_VOICE_DISC_COLOR', T.voiceDiscColor), // none = no disc: the logo sits in the ring on its own
    voiceLogoColor: env('WIDGET_VOICE_LOGO_COLOR', BRAND.orange),
    subtitleColor: env('WIDGET_SUBTITLE_COLOR', T.subtitleColor),
    subtitleSize: num('WIDGET_SUBTITLE_FONT_SIZE', 13), // px
    subtitleGap: Number.isFinite(Number(env('WIDGET_SUBTITLE_GAP', '2'))) ? Number(env('WIDGET_SUBTITLE_GAP', '2')) : 2, // px above the subtitle
    startBgColor: env('WIDGET_START_BG_COLOR', T.startBgColor), // the Chat / Voice start screen
    // The launcher: the logo on a solid tile (none = the logo on its own), and the logo painted in one colour (none = as uploaded)
    launcherBg: hexOrNone(env('WIDGET_LAUNCHER_BG_COLOR', T.launcherBg)),
    logoTint: tint,
    logoFilter: tintFilter(tint),
    sendButtonColor: env('WIDGET_SEND_BUTTON_COLOR', T.sendButtonColor),
    bubbleShadow: env('WIDGET_BUBBLE_SHADOW', T.bubbleShadow) === 'on',
    closeButtonColor: env('WIDGET_CLOSE_BUTTON_COLOR', T.closeButtonColor), // solid background of the launcher's close (X) state
    voiceIconPath: env('WIDGET_VOICE_ICON_PATH', ''), // empty = the logo image is shown in the ring
    iconUrls: { visualizer: logoUrl },
    animation: { codeVersion: '' },
    starterIconColor: '', dictateIconColor: env('WIDGET_MIC_COLOR', T.micColor), voiceStatusColor: '', voiceFootColor: '', startFootColor: '', chatFootColor: '',
    logoColor: env('WIDGET_LOGO_COLOR', T.logoColor), logoBgColor: env('WIDGET_LOGO_BG_COLOR', T.logoBgColor), chatIconColor: '', voiceIconColor: '',
    sendIconColor: env('WIDGET_SEND_ICON_COLOR', T.sendIconColor), inputColor: '',
    popupText: env('WIDGET_POPUP_TEXT', w.popupText), // | starts a new line (first line bold)
    startTitle: env('WIDGET_START_TITLE', 'Hello!'),
    startLead: env('WIDGET_START_LEAD', w.startLead),
    fallbackVoice: env('WIDGET_BROWSER_VOICE', 'auto'), // auto | female|en-US | male|en-US | a voice name
    retentionHours: 24,
    messageFontSize: num('WIDGET_MESSAGE_FONT_SIZE', 14),
    topbarFontSize: num('WIDGET_TITLE_FONT_SIZE', 20),
    iconSize: 34,
    language: s.sttLanguage,
    voiceEnabled: s.voiceEnabled,
    serverVoice: serverVoiceReady(), // false: the widget uses the browser voice straight away, without asking the server
    serverStt: serverSttReady(),     // false: never record audio for the server; browsers without speech recognition get chat only
    chatEnabled: s.chatEnabled,
    phrases: WIDGET_PHRASES,
  }
}

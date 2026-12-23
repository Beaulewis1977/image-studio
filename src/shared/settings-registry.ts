// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// The Settings page's map: its sections (in order), their sub-headings, and
// every setting on it, with the words search finds it by and what "Reset to
// default" may do.
//
// Each setting on the page is wrapped in <SettingItem id="…"> (renderer), and a
// test checks that every id here is on the page exactly once, and that every
// key of AppSettings is claimed here or listed in SET_ELSEWHERE.
//
// Pure data and functions: no React, no DOM, no Node.

import { DEFAULT_PROVIDER_SPENDING, DEFAULT_SETTINGS, type AppSettings } from './types'

export type SectionId =
  | 'general'
  | 'account'
  | 'generation'
  | 'chat'
  | 'presets'
  | 'skills'
  | 'billing'
  | 'library'
  | 'files'
  | 'gallery'
  | 'phone'
  | 'batch'
  | 'video'
  | 'data'
  | 'advanced'

export interface SubsectionDef {
  /** Unique across the page (used in links and the menu). */
  id: string
  title: string
}

export interface SectionDef {
  id: SectionId
  title: string
  description: string
  /** A lucide icon name (the renderer maps it). */
  icon: string
  subsections?: SubsectionDef[]
  /** Extra words for the section as a whole. */
  keywords?: string[]
  /** Arrives in a later phase: shown as a short note. */
  later?: string
}

export const SECTIONS: SectionDef[] = [
  {
    id: 'general',
    title: 'General',
    description: 'How the app looks and starts.',
    icon: 'sliders'
  },
  {
    id: 'account',
    title: 'Providers & accounts',
    description:
      'Each provider’s API keys, saved encrypted on this PC. Requests are billed to your API accounts (OpenAI: your monthly API credit, not your ChatGPT plan; Google: your paid Gemini API key), never a subscription sign-in.',
    icon: 'key',
    subsections: [
      { id: 'account-keys', title: 'OpenAI' },
      { id: 'account-models', title: 'OpenAI models' },
      { id: 'account-google', title: 'Google Gemini' },
      { id: 'account-anthropic', title: 'Anthropic' },
      { id: 'account-custom', title: 'Custom endpoints' }
    ],
    keywords: [
      'openai',
      'google',
      'gemini',
      'providers',
      'billing',
      'organization',
      'api key',
      'custom',
      'endpoint'
    ]
  },
  {
    id: 'generation',
    title: 'Generation defaults',
    description:
      'The options every new message starts with. Projects and chats can override them, and the composer can change them per message.',
    icon: 'image',
    subsections: [
      { id: 'generation-model', title: 'Image model' },
      { id: 'generation-output', title: 'Output' },
      { id: 'generation-mode', title: 'Mode & streaming' },
      { id: 'generation-edits', title: 'Edits & references' }
    ],
    keywords: ['image', 'defaults', 'options']
  },
  {
    id: 'chat',
    title: 'Chat model',
    description:
      'In Chat mode a GPT model talks with you, improves your prompt and decides when to create or edit an image.',
    icon: 'message',
    keywords: ['gpt', 'assistant', 'responses']
  },
  {
    id: 'presets',
    title: 'Style presets',
    description: 'Saved prompt snippets and option sets, global or per project.',
    icon: 'palette'
  },
  {
    id: 'skills',
    title: 'Skills',
    description:
      'Expert know-how for kinds of images (text, cutouts, edits, print…) that the chat model reads in Chat and General mode. Never added in Direct mode.',
    icon: 'book',
    keywords: ['skill', 'skills', 'agent skills', 'SKILL.md', 'load_skill', 'know-how']
  },
  {
    id: 'billing',
    title: 'Billing & budget',
    description: 'When to ask before spending, the daily cap, your monthly API credit and budgets.',
    icon: 'wallet',
    keywords: ['cost', 'credit', 'budget', 'price']
  },
  {
    id: 'library',
    title: 'Library & files',
    description: 'Where images are saved and how their files are named.',
    icon: 'folder',
    keywords: ['folder', 'files', 'save', 'pictures']
  },
  {
    id: 'files',
    title: 'File access',
    description:
      'Folders on this PC the app may read, for the Files page: read-only, never written to, and never on the phone. The AI may read only the folders with “The AI may read” on, and every list, search or read asks you on the PC first.',
    icon: 'folder-lock',
    subsections: [
      { id: 'files-folders', title: 'Approved folders' },
      { id: 'files-log', title: 'Access log' }
    ],
    keywords: ['folders', 'files', 'explorer', 'approved', 'read-only', 'access', 'browse', 'pc']
  },
  {
    id: 'gallery',
    title: 'Gallery',
    description: 'The gallery’s default view and thumbnail size.',
    icon: 'grid'
  },
  {
    id: 'phone',
    title: 'Phone & remote',
    description:
      'Use Image Studio from your phone over your Tailscale tailnet. Off by default; your keys never leave this PC.',
    icon: 'phone',
    keywords: ['mobile', 'tailscale', 'pair']
  },
  {
    id: 'batch',
    title: 'Batch',
    description:
      'One image per row of a spreadsheet with OpenAI’s Batch API (half price, within 24 hours), on the Batch page.',
    icon: 'layers',
    keywords: ['batch', 'csv', 'spreadsheet', 'recipes', 'chunk', 'jobs']
  },
  {
    id: 'video',
    title: 'Video & animation',
    description:
      'Animated images: GIF output from the image models, and local conversion with ffmpeg.',
    icon: 'film',
    keywords: ['gif', 'animation', 'ffmpeg', 'sora', 'mp4', 'webp']
  },
  {
    id: 'data',
    title: 'Data',
    description: 'Storage used by the app, and the Trash.',
    icon: 'database',
    keywords: ['storage', 'disk', 'trash', 'backup']
  },
  {
    id: 'advanced',
    title: 'Advanced',
    description: 'Logs, the app’s data folder and the model information it uses.',
    icon: 'wrench'
  }
]

export interface SettingDef {
  id: string
  section: SectionId
  /** A sub-heading of the section (SubsectionDef.id). */
  sub?: string
  label: string
  description?: string
  /** Words a search finds it by besides its label and description. */
  keywords?: string[]
  /**
   * The values it shows, as dotted paths (`generation.quality`). Empty for an
   * action or information (no "Changed", no reset).
   */
  keys?: string[]
  /**
   * One more key per custom endpoint you saved: this path with `{id}` as the
   * endpoint's id (`spending.providers.{id}.budget`). See keysOf.
   */
  perEndpoint?: string
  /** Never reset, with why (shown in its tooltip): keys, and your own data. */
  never?: string
}

/** What some settings depend on besides the settings: the custom endpoints you saved (their ids). */
export interface SettingsScope {
  endpoints: string[]
}

/** A setting's keys, with one per saved custom endpoint where it has them (perEndpoint). */
export function keysOf(def: SettingDef, scope?: SettingsScope): string[] {
  const keys = def.keys ?? []
  if (!def.perEndpoint || !scope?.endpoints.length) return keys
  return [...keys, ...scope.endpoints.map((id) => def.perEndpoint!.replace('{id}', id))]
}

const KEYS = 'Keys are never reset: remove or replace them here'

export const SETTINGS: SettingDef[] = [
  // General
  {
    id: 'general.theme',
    section: 'general',
    label: 'Theme',
    description: 'Light, dark, or follow Windows.',
    keywords: ['appearance', 'dark mode', 'light mode', 'colors', 'system theme'],
    keys: ['theme']
  },
  {
    id: 'general.restore',
    section: 'general',
    label: 'Reopen where I left off',
    description: 'Start on the screen that was open when the app closed.',
    keywords: ['startup', 'start', 'last view', 'restore'],
    keys: ['restoreLastView']
  },
  {
    id: 'general.login',
    section: 'general',
    label: 'Open when I sign in to Windows',
    description: 'Off by default. Windows starts the app for you when you sign in.',
    keywords: ['startup', 'start', 'login', 'sign in', 'boot', 'autostart', 'run at startup'],
    keys: ['openAtLogin']
  },
  {
    id: 'general.language',
    section: 'general',
    label: 'Language',
    description: 'English for now.',
    keywords: ['locale', 'translation'],
    keys: ['language']
  },

  // Providers & accounts: OpenAI
  {
    id: 'account.api-key',
    section: 'account',
    sub: 'account-keys',
    label: 'API keys',
    description:
      'The key in use is used for every request; save several and switch. Saved encrypted with Windows (DPAPI); shown masked, never logged, never sent anywhere but api.openai.com.',
    keywords: [
      'sk-',
      'secret',
      'token',
      'credentials',
      'project key',
      'switch key',
      'several keys'
    ],
    never: KEYS
  },
  {
    id: 'account.admin-key',
    section: 'account',
    sub: 'account-keys',
    label: 'Admin key (optional)',
    description:
      'Lets Billing read your actual spend from OpenAI’s Costs API. A powerful key: the app only sends it to that one read-only request. Create it with an expiry date; Match my balance works without it.',
    keywords: ['admin', 'costs api', 'spend', 'usage'],
    never: KEYS
  },
  {
    id: 'account.test',
    section: 'account',
    sub: 'account-keys',
    label: 'Test connection',
    description: 'Lists the models your key can use. Free: no image is generated.',
    keywords: ['check', 'verify', 'connection', 'ping']
  },
  {
    id: 'account.models',
    section: 'account',
    sub: 'account-models',
    label: 'Models available',
    description:
      'The image and chat models your key can use, read from OpenAI; prices for new chat models.',
    keywords: [
      'models list',
      'new',
      'price not set',
      'prices',
      'gpt-image',
      'sunburst',
      'flare',
      'astra',
      'sol',
      'retiring',
      'shutdown'
    ]
  },
  {
    id: 'account.notes',
    section: 'account',
    sub: 'account-models',
    label: 'Model checks',
    description:
      'What the app learned while using your models (e.g. GPT-Image 2.6 in the chat image tool).',
    keywords: ['2.6', 'tool', 'fallback', 'check']
  },
  // Providers & accounts: Google Gemini (Phase 9a)
  {
    id: 'account.google-keys',
    section: 'account',
    sub: 'account-google',
    label: 'Google Gemini API keys',
    description:
      'A Gemini API key from a project with billing (the paid tier). Saved encrypted with Windows; shown masked, never logged, only ever sent to generativelanguage.googleapis.com. Never your Google sign-in.',
    keywords: ['google', 'gemini', 'ai studio', 'aistudio', 'key', 'nano banana', 'paid tier'],
    never: KEYS
  },
  {
    id: 'account.google-models',
    section: 'account',
    sub: 'account-google',
    label: 'Google models available',
    description:
      'Test the connection, and the Gemini chat and Nano Banana image models your key can use; prices for new chat models.',
    keywords: [
      'gemini',
      'new',
      'price not set',
      'nano banana',
      'hydrogen',
      'neon',
      'flash',
      'models list',
      'test connection'
    ]
  },

  // Providers & accounts: Anthropic (1.13.0)
  {
    id: 'account.anthropic-keys',
    section: 'account',
    sub: 'account-anthropic',
    label: 'Anthropic API keys',
    description:
      'A Claude API key tied to one workspace, from the Claude Console. Saved encrypted with Windows; shown masked, never logged, only ever sent to api.anthropic.com. Never your Claude sign-in.',
    keywords: ['anthropic', 'claude', 'console', 'key', 'workspace'],
    never: KEYS
  },
  {
    id: 'account.anthropic-models',
    section: 'account',
    sub: 'account-anthropic',
    label: 'Claude models available',
    description:
      'Test the connection, and the Claude chat models your key can use; prices for new chat models.',
    keywords: [
      'claude',
      'opus',
      'sonnet',
      'haiku',
      'fable',
      'new',
      'price not set',
      'models list',
      'test connection'
    ]
  },
  // Providers & accounts: custom OpenAI-compatible endpoints (Phase 10a)
  {
    id: 'account.custom-endpoints',
    section: 'account',
    sub: 'account-custom',
    label: 'Custom endpoints',
    description:
      'OpenAI-compatible servers you add yourself (an aggregator, or a model server on this PC): their address, key, models and prices.',
    keywords: [
      'custom',
      'endpoint',
      'openai-compatible',
      'compatible',
      'openrouter',
      'groq',
      'together',
      'lm studio',
      'ollama',
      'local',
      'base url',
      'third-party'
    ],
    never: 'Your endpoints are never reset: remove them here'
  },

  // Generation defaults
  {
    id: 'generation.image-model',
    section: 'generation',
    sub: 'generation-model',
    label: 'Image and video model',
    description:
      'The models the chat uses when it makes something, from any provider you have a key for. Retiring models show their shutdown date.',
    keywords: ['gpt-image', 'sunburst', 'flare', 'model', 'video', 'create', 'provider'],
    keys: ['generation.imageModel', 'generation.videoModel']
  },
  {
    id: 'generation.size',
    section: 'generation',
    sub: 'generation-output',
    label: 'Size',
    description:
      'Auto lets the model choose. GPT-Image 2.5 and 2.6 also take custom sizes up to 4K.',
    keywords: [
      'aspect ratio',
      'resolution',
      'dimensions',
      'width',
      'height',
      'portrait',
      'landscape',
      'square'
    ],
    keys: ['generation.size']
  },
  {
    id: 'generation.quality',
    section: 'generation',
    sub: 'generation-output',
    label: 'Quality',
    description: 'Higher quality takes longer and costs more.',
    keywords: ['detail', 'low', 'high', 'xhigh', 'max'],
    keys: ['generation.quality']
  },
  {
    id: 'generation.count',
    section: 'generation',
    sub: 'generation-output',
    label: 'Images per message',
    description: 'Each image is billed separately.',
    keywords: ['number', 'count', 'n', 'variations'],
    keys: ['generation.count']
  },
  {
    id: 'generation.format',
    section: 'generation',
    sub: 'generation-output',
    label: 'File format',
    description: 'PNG keeps every detail; JPEG and WebP are smaller.',
    keywords: ['png', 'jpeg', 'jpg', 'webp', 'gif', 'svg', 'compression'],
    keys: ['generation.format']
  },
  {
    id: 'generation.background',
    section: 'generation',
    sub: 'generation-output',
    label: 'Background',
    description: 'Transparent needs PNG or WebP.',
    keywords: ['transparent', 'alpha', 'opaque', 'cutout'],
    keys: ['generation.background']
  },
  {
    id: 'generation.extras',
    section: 'generation',
    sub: 'generation-output',
    label: 'Model options',
    description:
      'Options only the chosen model has (e.g. compression, moderation and complexity on GPT-Image).',
    keywords: ['compression', 'moderation', 'safety', 'filter', 'complexity', 'planning', 'style'],
    keys: ['generation.extras']
  },
  {
    id: 'generation.mode',
    section: 'generation',
    sub: 'generation-mode',
    label: 'Mode for new chats',
    description:
      'Chat: the chat model improves your prompt and keeps the conversation’s context. Direct: your exact prompt goes to the image model. General: a text chat that makes no images or videos.',
    keywords: ['chat mode', 'direct mode', 'general mode', 'text chat', 'rewrite', 'prompt'],
    keys: ['generation.mode']
  },
  {
    id: 'generation.streaming',
    section: 'generation',
    sub: 'generation-mode',
    label: 'Show previews while generating',
    description:
      'Partial images appear as the image renders. Each preview adds a little to the cost.',
    keywords: ['stream', 'partial images', 'preview', 'progress'],
    keys: ['generation.stream', 'generation.partialImages']
  },
  {
    id: 'edits.location',
    section: 'generation',
    sub: 'generation-edits',
    label: 'Remove location before sending',
    description:
      'When an image you attach has GPS or place data, a copy without it is sent. Your file is never changed.',
    keywords: ['gps', 'exif', 'metadata', 'privacy', 'location', 'attach', 'upload', 'photo'],
    keys: ['edits.removeLocation']
  },
  {
    id: 'edits.reference-size',
    section: 'generation',
    sub: 'generation-edits',
    label: 'Send references at most 2048 px',
    description:
      'Offers a smaller copy of larger references, to save on input tokens. Off by default: images are only made smaller when they’re over the model’s limits.',
    keywords: ['resize', 'downscale', 'reference', 'attach', 'size', 'input tokens', 'cost'],
    keys: ['edits.maxReferenceEdge']
  },
  {
    id: 'edits.variations',
    section: 'generation',
    sub: 'generation-edits',
    label: 'Variations',
    description: 'How many variations “Variations…” makes by default (each is billed).',
    keywords: ['variation', 'alternatives', 'count'],
    keys: ['edits.variationCount']
  },

  // Chat model
  {
    id: 'chat.model',
    section: 'chat',
    label: 'Chat model',
    description: 'GPT-6.2 Sol is the everyday choice; Astra is the most capable.',
    keywords: ['gpt', 'astra', 'sol', 'terra', 'luna', 'model'],
    keys: ['chat.model']
  },
  {
    id: 'chat.effort',
    section: 'chat',
    label: 'Reasoning effort',
    description:
      'How much the model thinks before answering. Only the values the model allows are shown.',
    keywords: ['reasoning', 'thinking', 'effort', 'minimal', 'xhigh'],
    keys: ['chat.reasoningEffort']
  },
  {
    id: 'chat.instructions',
    section: 'chat',
    label: 'System instructions',
    description: 'Added to every Chat-mode request, before project instructions.',
    keywords: ['prompt', 'system prompt', 'style', 'custom instructions'],
    keys: ['chat.systemInstructions']
  },
  {
    id: 'chat.preview',
    section: 'chat',
    label: 'Preview instructions',
    description:
      'The full instructions a new chat would get right now: your system instructions, the project’s, the app’s guidance and the skills. Free: nothing is sent.',
    keywords: ['preview', 'instructions', 'skills', 'what is sent']
  },

  // Later phases
  {
    id: 'presets.list',
    section: 'presets',
    label: 'Style presets for every chat',
    description:
      'A preset adds its text to your message (before or after your words) and can set options. Pick one with Style in the composer. A project’s own presets are on its page.',
    keywords: ['preset', 'snippet', 'style', 'product photo', 'pixel art', 'brand']
  },
  {
    id: 'skills.list',
    section: 'skills',
    label: 'Image skills',
    description:
      'Built-in skills and yours: turn any off, view, duplicate to edit, or write your own. Skills are text only: they can’t change models, settings or budgets.',
    keywords: ['skill', 'on', 'off', 'new skill', 'duplicate', 'built-in'],
    keys: ['skills.off']
  },
  {
    id: 'billing.ask-above',
    section: 'billing',
    label: 'Ask before sending above',
    description:
      'Every message shows its estimate; the app asks first above this amount, for an unknown price, or for video.',
    keywords: ['budget', 'limit', 'threshold', 'confirm', 'cost', 'estimate', 'warning'],
    keys: ['spending.askAboveUsd']
  },
  {
    id: 'billing.daily-cap',
    section: 'billing',
    label: 'Daily spending cap',
    description: 'A hard stop for the day. Off by default.',
    keywords: ['budget', 'limit', 'hard stop', 'cap', 'day', 'spend'],
    keys: ['spending.dailyCap']
  },
  {
    id: 'billing.credit',
    section: 'billing',
    label: 'OpenAI monthly API credit',
    description:
      'The credit that comes with your ChatGPT plan: amount, renewal day, the balance now, paid credits or auto-recharge, and what it covers.',
    keywords: [
      'credit',
      'balance',
      'renewal',
      'prorated',
      'pro',
      'auto-recharge',
      'billed to card',
      'covers'
    ],
    keys: ['spending.providers.openai.credit']
  },
  {
    id: 'billing.google-credit',
    section: 'billing',
    label: 'Google AI Pro monthly credit',
    description:
      'The $10 a month of Gemini API credit with Google AI Pro (claimed in AI Studio): renewal day, the balance AI Studio shows, carrying over, and your Prepay balance past it.',
    keywords: [
      'google',
      'gemini',
      'ai pro',
      'ai studio',
      'developer program',
      'credit',
      'prepay',
      'carries over',
      'rollover'
    ],
    // Its costsProjectId is OpenAI's idea (always null for Google): reset with the credit.
    keys: ['spending.providers.google.credit', 'spending.providers.google.costsProjectId']
  },
  {
    id: 'billing.anthropic-credit',
    section: 'billing',
    label: 'Anthropic monthly API credit',
    description:
      'The monthly Claude API credit that comes with a Claude Max, Ultra or Team plan (claimed on claude.ai): renewal day and the balance the Claude Console shows.',
    keywords: ['anthropic', 'claude', 'max', 'ultra', 'team', 'credit', 'balance', 'console'],
    // Its costsProjectId is OpenAI's idea (always null here): reset with the credit.
    keys: ['spending.providers.anthropic.credit', 'spending.providers.anthropic.costsProjectId']
  },
  {
    id: 'billing.budgets',
    section: 'billing',
    label: 'Monthly budgets',
    description:
      'All providers per month, and each provider per credit period (or month); warnings and a hard stop.',
    keywords: ['budget', 'hard stop', 'limit', 'month', 'send anyway', 'google', 'gemini', 'video'],
    keys: [
      'spending.overall',
      'spending.providers.openai.budget',
      'spending.providers.google.budget',
      'spending.providers.anthropic.budget',
      'spending.video'
    ],
    // Each custom endpoint's budget too (it's in Monthly budgets on the page).
    perEndpoint: 'spending.providers.{id}.budget'
  },
  {
    id: 'billing.warn-at',
    section: 'billing',
    label: 'Warn at',
    keywords: ['warning', '75', '90', 'percent'],
    keys: ['spending.warnAt']
  },
  {
    id: 'billing.time-zone',
    section: 'billing',
    label: 'Time zone',
    description: 'For days, months, renewals and the daily cap.',
    keywords: ['time zone', 'timezone', 'chicago', 'day', 'month'],
    keys: ['spending.timeZone']
  },
  {
    id: 'billing.prices',
    section: 'billing',
    label: 'Price table',
    description:
      'The prices every estimate and cost uses: bundled with the app, dated, with their sources. Type a higher price of your own to use it instead (never a lower one: the budgets never count less than the bundled price). Reset goes back to the bundled one.',
    keywords: ['prices', 'price table', 'per token', 'override', 'my prices', 'rates', 'cost per'],
    keys: [
      'spending.providers.openai.priceOverrides',
      'spending.providers.google.priceOverrides',
      'spending.providers.anthropic.priceOverrides'
    ]
  },
  {
    id: 'billing.costs-project',
    section: 'billing',
    label: 'OpenAI project for Image Studio',
    keywords: ['project', 'proj_', 'costs api', 'admin'],
    keys: ['spending.providers.openai.costsProjectId']
  },
  {
    id: 'gallery.view',
    section: 'gallery',
    label: 'Default view',
    description: 'Square tiles, whole images, or a list with details.',
    keywords: ['grid', 'list', 'layout', 'thumbnails'],
    keys: ['gallery.view']
  },
  {
    id: 'gallery.size',
    section: 'gallery',
    label: 'Thumbnail size',
    description:
      'The tiles’ size when the gallery opens (the slider in the gallery changes it too).',
    keywords: ['thumbnails', 'zoom', 'tile', 'grid'],
    keys: ['gallery.size']
  },
  {
    id: 'gallery.sort',
    section: 'gallery',
    label: 'Sort by',
    keywords: ['order', 'newest', 'oldest', 'name', 'cost', 'rating'],
    keys: ['gallery.sort']
  },
  {
    id: 'gallery.uploads',
    section: 'gallery',
    label: 'Show uploaded images in All',
    description:
      'Images you attached are copies in the app’s data folder. Off: they show under the Uploaded filter only.',
    keywords: ['uploads', 'attachments', 'filter'],
    keys: ['gallery.includeUploads']
  },
  {
    id: 'phone.access',
    section: 'phone',
    label: 'Phone access',
    description:
      'Off by default. On: 127.0.0.1 only, published to your tailnet with tailscale serve (never Funnel or a router port).',
    keywords: ['companion', 'mobile', 'serve', 'on', 'off', 'tailnet']
  },
  {
    id: 'phone.port',
    section: 'phone',
    label: 'Phone address port',
    description: 'The HTTPS port in the phone’s address (default 8444; not another app’s).',
    keywords: ['port', 'address', 'url', '8444', 'tailscale serve']
  },
  {
    id: 'phone.setup',
    section: 'phone',
    label: 'Set up your phone',
    description: 'Tailscale on this PC and your phone, HTTPS certificates, then pairing.',
    keywords: ['wizard', 'tailscale', 'install', 'winget', 'sign in', 'https', 'qr', 'pair', 'code']
  },
  {
    id: 'phone.devices',
    section: 'phone',
    label: 'Paired phones',
    description: 'Rename, test push alerts or revoke a phone; last seen for each.',
    keywords: ['devices', 'revoke', 'unpair', 'last seen']
  },
  {
    id: 'phone.readOnly',
    section: 'phone',
    label: 'Read-only',
    description: 'Phones can look and download, but not send, change or upload.',
    keywords: ['read only', 'view only']
  },
  {
    id: 'phone.confirmOnPc',
    section: 'phone',
    label: 'Confirm on PC',
    description: 'Every “needs your OK” from the phone is confirmed on the PC.',
    keywords: ['approve', 'confirm', 'budget', 'billed to card']
  },
  {
    id: 'phone.push',
    section: 'phone',
    label: 'Push alerts',
    description:
      'When a generation finishes, fails or waits for your OK; no prompt or image in it.',
    keywords: ['notifications', 'web push', 'alerts']
  },
  {
    id: 'phone.activity',
    section: 'phone',
    label: 'Activity',
    description: 'What phones did, a test of the live connection, and diagnostics.',
    keywords: ['log', 'diagnostics', 'history']
  },
  {
    id: 'video.status',
    section: 'video',
    label: 'Google video (Gemini Omni)',
    description:
      'Videos with Gemini Omni 1.2 Flash and your Gemini key: length, resolution and aspect ratio, the price per second, and what Google keeps. Every Veo model in the Gemini API is shut down, and OpenAI shut down its video API in 2026.',
    keywords: [
      'video',
      'omni',
      'gemini',
      'google',
      'veo',
      'sora',
      'length',
      'seconds',
      'resolution',
      '360p',
      '720p',
      'aspect',
      'portrait',
      'synthid',
      'mp4'
    ],
    keys: ['generation.video']
  },
  {
    id: 'video.ffmpeg',
    section: 'video',
    label: 'ffmpeg',
    description:
      'Converts animations to GIF, animated WebP, MP4 or WebM on this PC (free). A one-time download you agree to (the pinned LGPL build), or your own ffmpeg.exe.',
    keywords: ['ffmpeg', 'convert', 'mp4', 'webm', 'webp', 'download', 'license', 'lgpl']
  },
  {
    id: 'video.convert',
    section: 'video',
    label: 'Conversion defaults (Convert… only)',
    description:
      'What Convert… and Make animation… start with: format, frames per second, width, loop or repeat, WebP quality, frame length. Conversions run on this PC and are free.',
    keys: ['animation'],
    keywords: ['convert', 'gif', 'webp', 'mp4', 'webm', 'vp9', 'av1', 'loop', 'fps', 'frames']
  },
  {
    id: 'video.gif',
    section: 'video',
    label: 'Animated GIF defaults',
    description:
      'Frames and frame length for GIFs from GPT-Image 2.6 Sunburst and Flare (it may need preview access).',
    keywords: ['gif', 'animation', 'frames', 'frame length', 'animated']
  },

  // Batch (Phase 15)
  {
    id: 'batch.folder',
    section: 'batch',
    label: 'Main folder',
    description:
      'Every batch job gets its own folder inside it (never an existing one): masters, results.csv, the check report.',
    keywords: ['folder', 'location', 'path', 'jobs', 'output'],
    keys: ['batch.folder']
  },
  {
    id: 'batch.budget',
    section: 'batch',
    label: 'Batch budget',
    description:
      'Batch spending per calendar month, on top of the OpenAI and overall budgets (it counts toward both). Never counted or stopped by the daily cap. A chunk that would go over a hard stop isn’t sent.',
    keywords: ['budget', 'hard stop', 'limit', 'month', 'cost'],
    keys: ['spending.batch']
  },

  // Library & files
  {
    id: 'library.folder',
    section: 'library',
    label: 'Library folder',
    description: 'Every image is saved here. The default is Pictures\\Image Studio.',
    keywords: ['folder', 'location', 'path', 'pictures', 'directory'],
    keys: ['library.folder']
  },
  {
    id: 'library.pattern',
    section: 'library',
    label: 'File name pattern',
    description:
      'Use {project}, {session}, {date}, {time}, {title}, {model} and {n}; / makes folders. A name that’s taken gets a suffix, never overwritten.',
    keywords: ['naming', 'file names', 'template', 'rename'],
    keys: ['library.namePattern']
  },
  {
    id: 'library.autosave',
    section: 'library',
    label: 'Save images automatically',
    description: 'Save every generated image to the library folder as it arrives.',
    keywords: ['auto save', 'download'],
    keys: ['library.autoSave']
  },
  {
    id: 'library.metadata',
    section: 'library',
    label: 'Metadata with saved images',
    description:
      'Prompt, model and options saved with each image: in a sidecar .json file, or inside the PNG (other formats get a sidecar).',
    keywords: ['sidecar', 'json', 'png text', 'exif', 'auto save'],
    keys: ['library.metadata']
  },
  {
    id: 'library.export',
    section: 'library',
    label: 'Export defaults',
    description:
      'What an export includes unless you change it in the Export dialog. Exports are copies: your images are never moved.',
    keywords: ['export', 'metadata', 'sidecar', 'png text', 'privacy', 'location'],
    keys: ['library.export']
  },

  {
    id: 'library.print',
    section: 'library',
    label: 'Print sizes',
    description:
      'Sizes in mm or inches at a PPI. Pick one in the composer’s Print size to set the image size; Save for print writes a PNG at its exact pixels with the PPI in it. Never reset.',
    keywords: ['print', 'ppi', 'dpi', 'mm', 'inches', 'card', 'sticker', 'poster', 'bleed', 'trim']
  },
  {
    id: 'library.import',
    section: 'library',
    label: 'Import from library folder',
    description:
      'Add images that are in your library folder but not in the gallery (for example, ones you copied there). Nothing is moved or changed.',
    keywords: ['import', 'add', 'scan', 'existing', 'files', 'restore']
  },
  {
    id: 'library.missing',
    section: 'library',
    label: 'Check for missing files',
    description:
      'Find images whose file was moved or deleted outside the app. They show as missing; nothing is repaired or deleted by itself.',
    keywords: ['missing', 'moved', 'deleted', 'locate', 'broken', 'offline']
  },

  // File access (Phase 12a): not in settings.json, so nothing here is ever reset.
  {
    id: 'files.folders',
    section: 'files',
    sub: 'files-folders',
    label: 'Approved folders',
    description:
      'Add a folder with the Windows folder picker to browse it on the Files page and attach its files. Read-only: the app never writes, renames, moves or deletes anything in it. Never a whole drive, a network folder, AppData, Windows, Program Files or the app’s own data folder.',
    keywords: [
      'folder',
      'approve',
      'add folder',
      'remove',
      'read-only',
      'explorer',
      'files',
      'onedrive',
      'drive',
      'browse'
    ],
    never: 'Approved folders are never reset: remove them here'
  },
  {
    id: 'files.log',
    section: 'files',
    sub: 'files-log',
    label: 'Access log',
    description:
      'Every folder approved or removed, every file previewed, attached or shown in its folder, and every refusal, with what was refused and why. Never a file’s content. Kept 90 days (at most 10,000 lines), never backed up.',
    keywords: ['log', 'history', 'refused', 'audit', 'clear', 'access'],
    never: 'The access log is never reset: clear it here'
  },

  // Data
  {
    id: 'data.thumbs',
    section: 'data',
    label: 'Thumbnail cache',
    description:
      'Small copies the gallery shows. Clearing it removes only those; they’re made again as needed.',
    keywords: ['thumbnails', 'cache', 'clear', 'disk', 'space']
  },
  {
    id: 'data.storage',
    section: 'data',
    label: 'Storage used',
    description: 'The app’s data, your image library and the Trash.',
    keywords: ['disk', 'space', 'size', 'usage']
  },
  {
    id: 'data.retention',
    section: 'data',
    label: 'Empty the Trash automatically',
    description: 'Off by default: nothing is ever deleted unless you empty the Trash yourself.',
    keywords: ['retention', 'auto delete', 'purge', 'days'],
    keys: ['data.trashRetentionDays']
  },
  {
    id: 'data.trash',
    section: 'data',
    label: 'Trash',
    description: 'Deleted projects, chats and images, until you restore them or empty the Trash.',
    keywords: ['deleted', 'restore', 'recycle bin', 'bin']
  },
  {
    id: 'data.backup',
    section: 'data',
    label: 'Backup and import',
    description:
      'One .zip of your chats, projects, records and settings (never your keys), and bringing one back. Import keeps your current data as a dated copy.',
    keywords: ['backup', 'export', 'import', 'restore']
  },

  // Advanced
  {
    id: 'advanced.folders',
    section: 'advanced',
    label: 'App folders',
    description: 'The app’s data and log folders.',
    keywords: ['logs', 'appdata', 'data folder', 'debug']
  },
  {
    id: 'advanced.resumable',
    section: 'advanced',
    label: 'Keep replies resumable at the provider',
    description:
      'Replies survive the app closing and are never paid for twice; the provider keeps them (OpenAI: at least 30 days).',
    keywords: ['store', 'resume', 'privacy', 'retention', 'crash', 'kept'],
    keys: ['advanced.resumableChats']
  },
  {
    id: 'advanced.capabilities',
    section: 'advanced',
    label: 'Model information',
    description:
      'What each model can do comes from OpenAI’s docs, checked on a date and bundled with the app.',
    keywords: ['capabilities', 'docs', 'sources', 'model map']
  },
  {
    id: 'advanced.about',
    section: 'advanced',
    label: 'About',
    keywords: ['version', 'about', 'build']
  }
]

/** AppSettings keys with their own control elsewhere (not on the Settings page). */
export const SET_ELSEWHERE: Record<string, string> = {
  schemaVersion: 'The settings file’s version (upgrades keep a backup of the old file)',
  pickers: 'The model pickers (favorites and recent models)',
  onboarded: 'The first-run setup',
  window: 'The window’s size and place (saved when you move it)',
  phone:
    'Settings → Phone & remote: changed through the phone companion’s own panel (never by Reset, like pairings)',
  print: 'Settings → Library & files → Print sizes (your own list, never reset)',
  models:
    'Settings → Providers & accounts → each models list: models you hid and your prices for new chat models (1.9.0; never reset)'
}

export type TargetKind = 'section' | 'sub' | 'setting'

export interface ResolvedTarget {
  kind: TargetKind
  id: string
  section: SectionId
}

const SECTION_BY_ID = new Map(SECTIONS.map((s) => [s.id as string, s]))
const SUB_SECTION = new Map(
  SECTIONS.flatMap((s) => (s.subsections ?? []).map((u) => [u.id, s.id] as const))
)
const SETTING_BY_ID = new Map(SETTINGS.map((s) => [s.id, s]))

export function sectionDef(id: string): SectionDef | undefined {
  return SECTION_BY_ID.get(id)
}

export function settingDef(id: string): SettingDef | undefined {
  return SETTING_BY_ID.get(id)
}

export function subsectionTitle(id: string): string | undefined {
  for (const s of SECTIONS) for (const u of s.subsections ?? []) if (u.id === id) return u.title
  return undefined
}

/** A link target (a section, a sub-heading or a setting). */
export function resolveTarget(target: string | null | undefined): ResolvedTarget | null {
  if (!target) return null
  if (SECTION_BY_ID.has(target))
    return { kind: 'section', id: target, section: target as SectionId }
  const sub = SUB_SECTION.get(target)
  if (sub) return { kind: 'sub', id: target, section: sub }
  const s = SETTING_BY_ID.get(target)
  if (s) return { kind: 'setting', id: target, section: s.section }
  return null
}

/** "Generation defaults › Quality": where a target is, in words (Back / Forward tooltips). */
export function targetLabel(target: string): string {
  const r = resolveTarget(target)
  if (!r) return target
  const section = SECTION_BY_ID.get(r.section)?.title ?? r.section
  if (r.kind === 'section') return section
  if (r.kind === 'sub') return `${section} › ${subsectionTitle(r.id) ?? r.id}`
  return `${section} › ${SETTING_BY_ID.get(r.id)?.label ?? r.id}`
}

// ─── Search ──────────────────────────────────────────────────────────────

/** Words that mean the same thing here: either side finds the other's settings. */
export const SYNONYMS: [string, string[]][] = [
  ['key', ['api key', 'secret', 'token', 'credentials']],
  ['cost', ['price', 'pricing', 'dollars', 'billing', 'spend']],
  ['phone', ['mobile', 'companion', 'push']],
  ['model', ['gpt', 'sunburst', 'flare', 'astra', 'sol']],
  ['dark', ['theme', 'appearance']],
  ['folder', ['directory', 'location', 'path']],
  ['delete', ['trash', 'remove', 'bin']],
  ['transparent', ['background', 'alpha']],
  ['video', ['sora', 'animation', 'gif']]
]

/** Lower case, no accents, curly quotes as straight. */
export function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .toLowerCase()
}

/** The words of a query (quotes and punctuation that aren't part of a word dropped). */
export function queryWords(query: string): string[] {
  return normalize(query)
    .split(/\s+/)
    .map((w) => w.replace(/^["'(]+|["'),]+$/g, ''))
    .filter(Boolean)
}

/** A word and what it also means (SYNONYMS, either direction). */
function expand(word: string): string[] {
  const out = new Set([word])
  for (const [k, vs] of SYNONYMS) {
    const group = [k, ...vs]
    if (group.some((g) => g.startsWith(word) || (word.length >= 3 && word.startsWith(g))))
      for (const g of group) out.add(g)
  }
  return [...out]
}

function haystackHas(text: string, word: string): boolean {
  // A word's start: the beginning, or after a space or punctuation (so "api" finds "(API)").
  let i = text.indexOf(word)
  while (i >= 0) {
    if (i === 0 || /[^a-z0-9]/.test(text[i - 1])) return true
    i = text.indexOf(word, i + 1)
  }
  return false
}

export interface SettingMatch {
  /** Every word matched. */
  match: boolean
  /** Words found only through keywords or synonyms (shown as "matches …"). */
  viaKeyword: string[]
}

/** Does a setting match a query? Every word must start a word in it (or a synonym must). */
export function matchSetting(def: SettingDef, query: string): SettingMatch {
  const words = queryWords(query)
  if (!words.length) return { match: true, viaKeyword: [] }
  const section = SECTION_BY_ID.get(def.section)
  const sub = def.sub ? subsectionTitle(def.sub) : undefined
  const visible = normalize(
    [def.label, def.description ?? '', section?.title ?? '', sub ?? ''].join(' \u0001 ')
  )
  const hidden = normalize([...(def.keywords ?? []), ...(section?.keywords ?? [])].join(' \u0001 '))
  const viaKeyword: string[] = []
  for (const w of words) {
    if (haystackHas(visible, w)) continue
    const alts = expand(w)
    if (alts.some((a) => haystackHas(hidden, a) || (a !== w && haystackHas(visible, a)))) {
      viaKeyword.push(w)
      continue
    }
    return { match: false, viaKeyword: [] }
  }
  return { match: true, viaKeyword }
}

/** The settings that match, in page order. */
export function searchSettings(query: string, defs: SettingDef[] = SETTINGS): SettingDef[] {
  return defs.filter((d) => matchSetting(d, query).match)
}

/** The words of a query to highlight on the page. */
export function highlightWords(query: string): string[] {
  return [...new Set(queryWords(query))].sort((a, b) => b.length - a.length)
}

// ─── Changed from default, and reset ─────────────────────────────────────

export const APP_DEFAULTS: AppSettings = DEFAULT_SETTINGS

export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[part]
  }
  return cur
}

/** A copy of `obj` with `path` set (objects along the way copied, never changed). */
function setPath(
  obj: Record<string, unknown>,
  path: string,
  value: unknown
): Record<string, unknown> {
  const [head, ...rest] = path.split('.')
  const out = { ...obj }
  if (!rest.length) {
    out[head] = value
    return out
  }
  const child = out[head]
  out[head] = setPath(
    child && typeof child === 'object' ? (child as Record<string, unknown>) : {},
    rest.join('.'),
    value
  )
  return out
}

/** Same value, order of object keys aside. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const bb = b as unknown[]
    return a.length === bb.length && a.every((x, i) => sameValue(x, bb[i]))
  }
  const ao = a as Record<string, unknown>
  const bo = b as Record<string, unknown>
  const keys = new Set([...Object.keys(ao), ...Object.keys(bo)])
  for (const k of keys) if (!sameValue(ao[k], bo[k])) return false
  return true
}

/**
 * A key's default. A custom endpoint's own spending (`spending.providers.<id>.…`,
 * not in the defaults by name) starts from the defaults every provider has.
 */
function defaultOf(path: string): unknown {
  const v = getPath(APP_DEFAULTS, path)
  if (v !== undefined) return v
  const own = /^spending\.providers\.[^.]+\.(.+)$/.exec(path)
  return own ? getPath(DEFAULT_PROVIDER_SPENDING, own[1]) : undefined
}

function valueOf(path: string, values: unknown): unknown {
  const v = getPath(values, path)
  return v === undefined ? defaultOf(path) : v
}

/** The setting differs from its default (false for actions, information and unknown values). */
export function isChanged(def: SettingDef, values: unknown, scope?: SettingsScope): boolean {
  const keys = keysOf(def, scope)
  if (!keys.length || values == null) return false
  return keys.some((k) => !sameValue(valueOf(k, values), defaultOf(k)))
}

export function canReset(def: SettingDef): boolean {
  return !def.never && !!def.keys?.length
}

/**
 * A patch that sets `keys` (dotted paths) to their values in `from`. Top-level
 * keys only, each whole (nested groups merged from `current`), as the
 * settings store takes them.
 */
export function patchFrom(
  keys: string[],
  from: unknown,
  current: Record<string, unknown>
): Record<string, unknown> {
  let next: Record<string, unknown> = {}
  for (const path of keys) {
    const v = valueOf(path, from)
    // A custom endpoint with no spending of its own is at its defaults already:
    // nothing to write (and part of an entry wouldn't be a valid one).
    const dot = path.lastIndexOf('.')
    if (
      dot > 0 &&
      getPath(current, path.slice(0, dot)) === undefined &&
      sameValue(v, defaultOf(path))
    )
      continue
    const top = path.split('.')[0]
    if (!(top in next)) {
      const cur = current[top]
      next[top] =
        cur && typeof cur === 'object' && !Array.isArray(cur)
          ? { ...(getPath(APP_DEFAULTS, top) as object), ...(cur as object) }
          : cur
    }
    next = setPath(next, path, v === undefined ? v : (JSON.parse(JSON.stringify(v)) as unknown))
  }
  return next
}

/** The patch that puts these settings back to their defaults. */
export function resetPatch(
  defs: SettingDef[],
  current: Record<string, unknown>,
  scope?: SettingsScope
): Record<string, unknown> {
  const keys = defs.filter(canReset).flatMap((d) => keysOf(d, scope))
  return patchFrom(keys, APP_DEFAULTS, current)
}

/**
 * The patch that undoes a reset (an Undo): a key goes back to what it was
 * (`before`) only if the reset changed it and it is still exactly what the
 * reset set (`reset`), so a change you made since stays. A custom endpoint's
 * key only for an endpoint there at the reset (`scope`) and still there now
 * (`scopeNow`): nothing is written for one removed since.
 */
export function undoPatch(
  defs: SettingDef[],
  before: Record<string, unknown>,
  reset: Record<string, unknown>,
  current: Record<string, unknown>,
  scope?: SettingsScope,
  scopeNow?: SettingsScope
): Record<string, unknown> {
  const still = scope && {
    endpoints: scope.endpoints.filter((id) => scopeNow?.endpoints.includes(id))
  }
  const keys = [...new Set(defs.filter(canReset).flatMap((d) => keysOf(d, still)))].filter(
    (k) =>
      !sameValue(valueOf(k, before), valueOf(k, reset)) &&
      sameValue(valueOf(k, current), valueOf(k, reset))
  )
  return patchFrom(keys, before, current)
}

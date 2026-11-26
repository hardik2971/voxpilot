import { z } from 'zod';

export const widgetAppearanceSchema = z.object({
  position: z.enum(['bottom-right', 'bottom-left']).default('bottom-right'),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#6D28D9'),
  title: z.string().trim().max(60).default('Talk to us'),
  subtitle: z.string().trim().max(120).default('Ask a question — our AI assistant answers instantly.'),
  buttonLabel: z.string().trim().max(30).default('Call AI assistant'),
  theme: z.enum(['light', 'dark', 'auto']).default('auto'),
});

export const widgetSettingsSchema = z.object({
  maxSessionSec: z.number().int().min(30).max(1800).default(300),
  collectContact: z.boolean().default(false),
  requireConsent: z.boolean().default(true),
  consentText: z.string().trim().max(300).default('This conversation is with an AI assistant and may be recorded and transcribed.'),
  allowTextInput: z.boolean().default(true),
  voiceReplies: z.boolean().default(true),
});

export const widgetSchema = z.object({
  name: z.string().trim().min(2).max(80),
  agentId: z.string().uuid(),
  allowedDomains: z.array(z.string().trim().toLowerCase().regex(/^(\*\.)?[a-z0-9.-]+(:\d+)?$/, 'Use a hostname such as example.com')).max(20).default([]),
  appearance: widgetAppearanceSchema.default(widgetAppearanceSchema.parse({})),
  settings: widgetSettingsSchema.default(widgetSettingsSchema.parse({})),
  isActive: z.boolean().default(true),
});

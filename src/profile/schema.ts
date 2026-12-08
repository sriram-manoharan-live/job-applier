import { z } from 'zod';

export const AnswerValueSchema = z.union([z.string(), z.boolean(), z.array(z.string())]);

const AddressSchema = z.object({
  line1: z.string(), line2: z.string().optional(), city: z.string(), state: z.string(),
  postalCode: z.string(), country: z.string(),
});

export const ProfileSchema = z.object({
  schemaVersion: z.literal(1).optional().default(1),
  person: z.object({ firstName: z.string(), lastName: z.string() }),
  preferredName: z.string().optional(), pronouns: z.string().optional(),
  contact: z.object({ email: z.email({ error: 'expected an email address' }), phone: z.string() }),
  phoneType: z.string().optional(), address: AddressSchema.optional(),
  links: z.object({ linkedin: z.string().optional(), github: z.string().optional(), website: z.string().optional() }).optional(),
  workAuthorization: z.object({ authorizedUS: z.boolean(), requiresSponsorship: z.boolean() })
    .catchall(z.union([z.boolean(), z.string()])),
  voluntary: z.object({ gender: z.string(), race: z.string(), hispanicLatino: z.string(), veteran: z.string(), disability: z.string() }),
  gpa: z.string().optional(), description: z.string().optional(), location: z.string().optional(),
  experience: z.array(z.object({ title: z.string(), company: z.string(), location: z.string().optional(), start: z.string(), end: z.string().nullable().optional(), current: z.boolean().optional(), description: z.string().optional() })).default([]),
  education: z.array(z.object({ school: z.string(), degree: z.string().optional(), field: z.string().optional(), start: z.string().optional(), end: z.string().optional(), gpa: z.string().optional() })).default([]),
  skills: z.array(z.string()).default([]), answers: z.record(z.string(), AnswerValueSchema).default({}),
  dummy: z.boolean().optional(), resume: z.string().min(1).optional(),
}).loose();

export type Profile = z.infer<typeof ProfileSchema>;

// The SMB and staffing pack's markers (R54), from their specs: one place for each ATS's markers.
import { applicantproSpec } from '../../drivers/applicantpro/spec.ts';
import { bullhornSpec } from '../../drivers/bullhorn/spec.ts';
import { ceipalSpec } from '../../drivers/ceipal/spec.ts';
import { clearcompanySpec } from '../../drivers/clearcompany/spec.ts';
import { comeetSpec } from '../../drivers/comeet/spec.ts';
import { freshteamSpec } from '../../drivers/freshteam/spec.ts';
import { specMarker } from '../../drivers/kit/spec.ts';
import { manatalSpec } from '../../drivers/manatal/spec.ts';
import { paycomSpec } from '../../drivers/paycom/spec.ts';
import { paycorSpec } from '../../drivers/paycor/spec.ts';
import { zohorecruitSpec } from '../../drivers/zohorecruit/spec.ts';
import type { Marker } from './types.ts';

export const zohorecruit: Marker = specMarker(zohorecruitSpec);
export const manatal: Marker = specMarker(manatalSpec);
export const comeet: Marker = specMarker(comeetSpec);
export const freshteam: Marker = specMarker(freshteamSpec);
export const paycom: Marker = specMarker(paycomSpec);
export const paycor: Marker = specMarker(paycorSpec);
export const clearcompany: Marker = specMarker(clearcompanySpec);
export const applicantpro: Marker = specMarker(applicantproSpec);
export const bullhorn: Marker = specMarker(bullhornSpec);
export const ceipal: Marker = specMarker(ceipalSpec);

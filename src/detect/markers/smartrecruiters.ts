import { smartrecruitersSpec } from '../../drivers/smartrecruiters/spec.ts';
import { specMarker } from '../../drivers/kit/spec.ts';
import type { Marker } from './types.ts';

/** From the SmartRecruiters spec (R49): one place for its markers. */
export const smartrecruiters: Marker = specMarker(smartrecruitersSpec);

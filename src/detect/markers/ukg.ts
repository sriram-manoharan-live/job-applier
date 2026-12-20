import { ukgSpec } from '../../drivers/ukg/spec.ts';
import { specMarker } from '../../drivers/kit/spec.ts';
import type { Marker } from './types.ts';

/** From the spec (R48, R49): one place for its markers. */
export const ukg: Marker = specMarker(ukgSpec);

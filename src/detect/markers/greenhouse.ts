import { greenhouseSpec } from '../../drivers/greenhouse/spec.ts';
import { specMarker } from '../../drivers/kit/spec.ts';
import type { Marker } from './types.ts';

/** From the Greenhouse spec (R48): one place for its markers. */
export const greenhouse: Marker = specMarker(greenhouseSpec);

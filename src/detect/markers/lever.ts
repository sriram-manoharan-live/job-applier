import { leverSpec } from '../../drivers/lever/spec.ts';
import { specMarker } from '../../drivers/kit/spec.ts';
import type { Marker } from './types.ts';

/** From the Lever spec (R48, R49): one place for its markers. */
export const lever: Marker = specMarker(leverSpec);

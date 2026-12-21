import { specMarker } from '../../drivers/kit/spec.ts';
import { successfactorsSpec } from '../../drivers/successfactors/spec.ts';
import type { Marker } from './types.ts';

/** From the spec (R48, R49): one place for its markers. */
export const successfactors: Marker = specMarker(successfactorsSpec);

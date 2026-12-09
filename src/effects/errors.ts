/** Option errors of the effects kit: `TerraViewError` with code `option-invalid`, like the viewer's. */
import { TerraViewError } from 'terra-viewer';

/** `option`: the option's path, e.g. `ScanOptions.radius`; `expected`: what it must be. */
export function optionError(option: string, expected: string): TerraViewError {
  return new TerraViewError('option-invalid', `${option} must be ${expected}`, { option, expected });
}

/** A positive finite number, or throws. */
export function positive(value: unknown, option: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw optionError(option, 'a positive number');
  return value;
}

/** A finite number ≥ 0, or throws. */
export function nonNegative(value: unknown, option: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw optionError(option, 'a number ≥ 0');
  return value;
}

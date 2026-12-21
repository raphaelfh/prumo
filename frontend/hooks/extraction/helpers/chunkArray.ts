/**
 * Helper to split array into chunks
 *
 * Reusable utility to split arrays into smaller groups.
 * Used for batch extraction chunking.
 */

/**
 * Splits an array into fixed-size chunks
 * 
 * @param array - Array to split
 * @param chunkSize - Size of each chunk
 * @returns Array of chunks
 * 
 * @example
 * ```ts
 * chunkArray([1, 2, 3, 4, 5], 2) // [[1, 2], [3, 4], [5]]
 * ```
 */
export function chunkArray<T>(array: T[], chunkSize: number): T[][] {
  if (chunkSize <= 0) {
    throw new Error('chunkSize must be greater than 0');
  }

  const chunks: T[][] = [];
  for (let i = 0; i < array.length; i += chunkSize) {
    chunks.push(array.slice(i, i + chunkSize));
  }
  return chunks;
}


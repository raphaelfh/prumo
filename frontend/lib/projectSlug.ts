/** Long enough to know the project by, short enough to read in a list of files. */
const MAX = 50;

/** The project's name as part of a file name, cut at a word; '' when nothing Latin is left of it. */
export function projectSlug(projectName: string): string {
  const slug = projectName
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  if (slug.length <= MAX) return slug;
  const cut = slug.slice(0, MAX + 1);
  return cut.slice(0, cut.lastIndexOf('-') > 0 ? cut.lastIndexOf('-') : MAX);
}

/** `name` with the project in front, so that the files of two projects can be told apart. */
export function projectFileName(projectName: string | undefined, name: string): string {
  const slug = projectSlug(projectName ?? '');
  return slug ? `${slug}-${name}` : name;
}

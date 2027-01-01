/**
 * The one link to the eligibility criteria. It carries the request the sidebar sends, so that an
 * untouched protocol opens at the criteria and not at its start box.
 */
import type {ComponentProps} from 'react';
import {Link} from 'react-router';

export function EligibilityLink(props: Omit<ComponentProps<typeof Link>, 'to' | 'state'>) {
  return <Link {...props} to={{search: '?tab=protocol&section=eligibility'}} state={{goToSection: true}}/>;
}

/**
 * The one link to the eligibility criteria. It carries the request the sidebar sends, so that an
 * untouched protocol opens at the criteria and not at its start box.
 */
import type {ComponentProps} from 'react';

import {GuardedLink} from '@/components/layout/GuardedLink';

export function EligibilityLink(props: Pick<ComponentProps<typeof GuardedLink>, 'className' | 'children'>) {
  return <GuardedLink {...props} to={{search: '?tab=protocol&section=eligibility'}} state={{goToSection: true}}/>;
}

import {useLayoutEffect, useRef} from 'react';
import {useLocation, useNavigate} from 'react-router';

/**
 * The person goes to `to` when the page of `at` is drawn and its effects have yet to run, once.
 * Each is an address after the `?`.
 */
export function PressBeforeEffects({at, to}: {at: string; to: string}) {
  const {search} = useLocation();
  const navigate = useNavigate();
  const isPressed = useRef(false);
  useLayoutEffect(() => {
    if (isPressed.current || search !== `?${at}`) return;
    isPressed.current = true;
    void navigate(`?${to}`);
  }, [search, at, to, navigate]);
  return null;
}

/**
 * A mutation that runs one request at a time. `isPending` disables a button
 * only from the next render, so a second press before it would write twice:
 * the guard here is set in the press itself and released when the request settles.
 * `mutate` says whether it took the press, for what the caller does beside it.
 * `isBusy` is true while a press would not be taken: unlike `isPending` it
 * outlasts `reset()`, which drops the answer and not the request.
 */
import {useMutation, type MutateOptions, type UseMutationOptions} from '@tanstack/react-query';
import {useRef, useState} from 'react';

export function useSingleFlightMutation<TData, TVariables>(options: UseMutationOptions<TData, Error, TVariables>) {
  const mutation = useMutation(options);
  const inFlight = useRef(false);
  const [isBusy, setBusy] = useState(false);

  const mutate = (variables: TVariables, callbacks?: MutateOptions<TData, Error, TVariables>) => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    const release = () => {
      inFlight.current = false;
      setBusy(false);
    };
    // The promise settles even after `reset()` or an unmount, which drop the callbacks.
    void mutation.mutateAsync(variables, callbacks).then(release, release);
    return true;
  };

  return {...mutation, mutate, isBusy};
}

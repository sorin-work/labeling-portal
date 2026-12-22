import { useCallback, useEffect, useRef } from 'react';
import { useFetcher } from 'react-router';

import { HOLD_RENEW_MINUTES, shouldRenewHold } from '~/domain/review-hold';

import { useLastInput } from '../use-active-time';

/**
 * Keeps the reviewer's hold alive while they work on the page, and returns a
 * function that renews it at once (starting a fix is the long case).
 */
export function useHoldRenewal(holding: boolean) {
  const fetcher = useFetcher();
  const lastInput = useLastInput();
  // the timer below must not start over on every render, so it goes through a
  // ref to whatever the fetcher's submit currently is
  const submit = useRef(fetcher.submit);
  useEffect(() => {
    submit.current = fetcher.submit;
  });
  const renew = useCallback(() => submit.current({ intent: 'renew' }, { method: 'post' }), []);

  useEffect(() => {
    if (!holding) return;
    const timer = window.setInterval(() => {
      const page = {
        visible: document.visibilityState === 'visible',
        lastInputAt: lastInput.current,
      };
      if (shouldRenewHold(page, Date.now())) renew();
    }, HOLD_RENEW_MINUTES * 60_000);
    return () => window.clearInterval(timer);
  }, [holding, lastInput, renew]);

  return renew;
}

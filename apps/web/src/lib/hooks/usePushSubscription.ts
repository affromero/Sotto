'use client';

import { useState, useCallback, useEffect, useSyncExternalStore } from 'react';

export type PushState = 'unsupported' | 'prompt' | 'granted' | 'denied' | 'loading' | 'unavailable';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function getBrowserPushState(): PushState {
  if (
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !('Notification' in window)
  ) {
    return 'unsupported';
  }
  const permission = Notification.permission;
  if (permission === 'granted') return 'granted';
  if (permission === 'denied') return 'denied';
  return 'prompt';
}

const noopSubscribe = () => () => {};

async function registered(subscription: PushSubscription, checkOnly: boolean): Promise<boolean> {
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) return false;
  const response = await fetch('/api/v1/notifications/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(checkOnly ? { check: { endpoint, keys } } : { endpoint, keys }),
  });
  if (!response.ok) throw new Error('Could not confirm this device');
  const result: { subscribed?: boolean } = await response.json();
  if (typeof result?.subscribed !== 'boolean') throw new Error('Unexpected subscription response');
  return result.subscribed;
}

async function currentDeviceRegistered(): Promise<boolean> {
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  return subscription ? registered(subscription, true) : false;
}

export function usePushSubscription() {
  const browserState = useSyncExternalStore(
    noopSubscribe,
    getBrowserPushState,
    () => 'loading' as PushState
  );

  // Browser permission survives a failed registration and switching profiles.
  const [stateOverride, setStateOverride] = useState<PushState | null>(null);
  const pushState = stateOverride ?? (browserState === 'granted' ? 'loading' : browserState);

  useEffect(() => {
    if (browserState !== 'granted' || stateOverride !== null) return;
    let active = true;
    void currentDeviceRegistered()
      .then((confirmed) => {
        if (active) setStateOverride(confirmed ? 'granted' : 'prompt');
      })
      .catch(() => {
        if (active) setStateOverride('unavailable');
      });
    return () => {
      active = false;
    };
  }, [browserState, stateOverride]);

  const subscribe = useCallback(async (): Promise<boolean> => {
    if (getBrowserPushState() === 'unsupported') return false;

    const vapidKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    if (!vapidKey) return false;

    try {
      const registration = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;

      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidKey) as BufferSource,
      });

      const confirmed = await registered(subscription, false);
      setStateOverride(confirmed ? 'granted' : 'prompt');
      return confirmed;
    } catch {
      setStateOverride(Notification.permission === 'denied' ? 'denied' : 'prompt');
      return false;
    }
  }, []);

  const unsubscribe = useCallback(async () => {
    if (!('serviceWorker' in navigator)) return;

    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) {
      setStateOverride('prompt');
      return;
    }

    const endpoint = subscription.endpoint;
    const response = await fetch('/api/v1/notifications/subscribe', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint }),
    });

    if (!response.ok || (await response.json())?.subscribed !== false) {
      throw new Error('Could not unregister this device');
    }
    setStateOverride('prompt');
    await subscription.unsubscribe();
  }, []);

  return { pushState, subscribe, unsubscribe };
}

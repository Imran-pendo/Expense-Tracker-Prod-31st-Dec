type TrackPropertyValue = string | number | boolean;

export type TrackProperties = Record<string, TrackPropertyValue>;

interface PendoAgent {
  track: (eventName: string, properties?: TrackProperties) => void;
}

declare global {
  interface Window {
    pendo?: PendoAgent;
  }
}

/**
 * Sends a Pendo Track Event. Safe to call when the Pendo agent isn't loaded,
 * and never throws, so analytics can't break the app flow.
 */
export function trackEvent(eventName: string, properties?: TrackProperties): void {
  try {
    window.pendo?.track(eventName, properties);
  } catch {
    // Tracking failures must not interrupt the user's action.
  }
}

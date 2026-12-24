import type { PeerOptions } from 'peerjs';

export const PEER_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:global.stun.twilio.com:3478' },
];

export const PEER_OPTIONS: PeerOptions = {
  config: {
    iceServers: PEER_ICE_SERVERS,
    sdpSemantics: 'unified-plan' as RTCSdpType,
  },
};

export const ROOM_PEER_CONNECT_TIMEOUT_MS = 10000;
export const ROOM_PEER_RETRY_DELAY_MS = 3000;

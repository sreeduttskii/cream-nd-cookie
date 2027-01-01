// CREAM nd COOKIE — Online WebRTC Voice, Video & Screen Share (via Supabase Realtime)

const CreamRTC = {
  pc: null,
  localStream: null,
  rtcChannel: null,
  roomId: null,
  micEnabled: true,
  camEnabled: true,

  init(onRemoteStream, onCallEnded) {
    this.onRemoteStream = onRemoteStream;
    this.onCallEnded = onCallEnded;
  },

  subscribeRoom(roomId) {
    if (this.rtcChannel) {
      sb.removeChannel(this.rtcChannel);
    }
    this.roomId = roomId;
    this.rtcChannel = sb.channel(`rtc:${roomId}`, {
      config: { broadcast: { self: false } },
    });

    this.rtcChannel
      .on('broadcast', { event: 'signal' }, async ({ payload }) => {
        if (!payload || payload.sender === window._cncTabId) return;

        if (payload.type === 'offer') {
          await this.ensurePeerConnection();
          await this.pc.setRemoteDescription(new RTCSessionDescription(payload.offer));
          const answer = await this.pc.createAnswer();
          await this.pc.setLocalDescription(answer);
          this.sendSignal({ type: 'answer', answer });
        } else if (payload.type === 'answer' && this.pc) {
          await this.pc.setRemoteDescription(new RTCSessionDescription(payload.answer));
        } else if (payload.type === 'ice' && this.pc && payload.candidate) {
          try {
            await this.pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
          } catch (_) {}
        } else if (payload.type === 'hangup') {
          this.endCall(false);
        }
      })
      .subscribe();
  },

  sendSignal(data) {
    if (!this.rtcChannel) return;
    this.rtcChannel.send({
      type: 'broadcast',
      event: 'signal',
      payload: { ...data, sender: window._cncTabId },
    });
  },

  async ensurePeerConnection() {
    if (this.pc) return;
    this.pc = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ],
    });

    this.pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.sendSignal({ type: 'ice', candidate: ev.candidate });
      }
    };

    this.pc.ontrack = (ev) => {
      if (this.onRemoteStream && ev.streams[0]) {
        this.onRemoteStream(ev.streams[0]);
      }
    };

    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => this.pc.addTrack(t, this.localStream));
    }
  },

  async startCall(roomId, { video = false, screen = false } = {}) {
    if (this.roomId !== roomId) this.subscribeRoom(roomId);

    if (screen) {
      this.localStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    } else {
      this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
    }

    this.micEnabled = true;
    this.camEnabled = video || screen;

    await this.ensurePeerConnection();
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this.sendSignal({ type: 'offer', offer });

    return this.localStream;
  },

  toggleMic() {
    if (!this.localStream) return false;
    this.micEnabled = !this.micEnabled;
    this.localStream.getAudioTracks().forEach((t) => (t.enabled = this.micEnabled));
    return this.micEnabled;
  },

  toggleCam() {
    if (!this.localStream) return false;
    this.camEnabled = !this.camEnabled;
    this.localStream.getVideoTracks().forEach((t) => (t.enabled = this.camEnabled));
    return this.camEnabled;
  },

  async shareScreen() {
    const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    const screenTrack = screenStream.getVideoTracks()[0];
    if (this.pc) {
      const sender = this.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
      if (sender) await sender.replaceTrack(screenTrack);
    }
    return screenStream;
  },

  endCall(notify = true) {
    if (notify) this.sendSignal({ type: 'hangup' });
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }
    if (this.onCallEnded) this.onCallEnded();
  },
};

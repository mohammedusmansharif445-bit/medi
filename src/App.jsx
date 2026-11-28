import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  CalendarDays,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleHelp,
  Clock3,
  CreditCard,
  Heart,
  LocateFixed,
  LockKeyhole,
  LogOut,
  MapPin,
  Menu,
  MessageCircle,
  Mic,
  MicOff,
  Phone,
  ShieldCheck,
  Sparkles,
  Star,
  Stethoscope,
  Upload,
  Video,
  X,
} from 'lucide-react';

const API_ROOT = '/api';
const guestUser = { name: 'Guest', mobile_number: null, isGuest: true };

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(`${API_ROOT}${path}`, {
      credentials: 'include',
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    });
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error('Cannot reach the DermConnect API. Start the app with "npm run dev" and check that the backend is running.');
    }
    throw error;
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = data?.error
      || (response.status >= 500
        ? 'The DermConnect API is unavailable. Start both the frontend and API with "npm run dev".'
        : 'Something went wrong. Please try again.');
    throw new Error(message);
  }
  return data || {};
}

const money = (cents) => new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
}).format(Number(cents) / 100);

function Avatar({ name, large = false }) {
  const initials = name.split(' ').filter(Boolean).slice(-2).map((part) => part[0]).join('');
  return <div className={`avatar ${large ? 'avatar-large' : ''}`}>{initials}</div>;
}

function DoctorCard({ doctor }) {
  return (
    <article className="doctor-card">
      <div className="doctor-card-top">
        <Avatar name={doctor.name} large />
        <div className="doctor-rating"><Star size={14} fill="currentColor" /> {Number(doctor.rating).toFixed(1)}</div>
      </div>
      <div className="doctor-name-row"><div><h3>{doctor.name}</h3><p className="doctor-specialty">{doctor.specialty}</p></div><BadgeCheck className="verified-icon" size={19} /></div>
      <p className="doctor-credentials">{doctor.credentials}</p>
      <div className="doctor-clinic"><MapPin size={15} /><span>{doctor.clinic}<small>{doctor.distance_km == null ? doctor.address : `${doctor.distance_km} km away · ${doctor.address}`}</small></span></div>
      <p className="doctor-bio">{doctor.bio}</p>
      <div className="doctor-card-footer"><div><strong>{money(doctor.fee_cents)}</strong><small>per consultation · browse only</small></div></div>
    </article>
  );
}

function VideoCall({ token, onLeave, contact }) {
  const localVideo = useRef(null);
  const remoteVideo = useRef(null);
  const [status, setStatus] = useState('Connecting securely…');
  const [error, setError] = useState('');
  const [muted, setMuted] = useState(false);
  const [remoteConnected, setRemoteConnected] = useState(false);

  useEffect(() => {
    let active = true;
    let stream;
    let socket;
    let peer;
    const queuedCandidates = [];

    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
        if (!active) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        localVideo.current.srcObject = stream;
        peer = new RTCPeerConnection({
          iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
        });
        stream.getTracks().forEach((track) => peer.addTrack(track, stream));
        peer.ontrack = (event) => {
          if (remoteVideo.current) remoteVideo.current.srcObject = event.streams[0];
          setRemoteConnected(true);
          setStatus('Connected');
        };
        peer.onicecandidate = (event) => {
          if (event.candidate) socket?.emit('ice-candidate', event.candidate);
        };
        peer.onconnectionstatechange = () => {
          if (peer.connectionState === 'failed') setError('The call connection failed. Check your network and try rejoining.');
          if (peer.connectionState === 'disconnected') setStatus('Reconnecting…');
        };
        socket = io({ auth: { token } });
        socket.on('connect', () => setStatus('Waiting for your clinician to join…'));
        socket.on('connect_error', (event) => setError(event.message));
        socket.on('peer-ready', async () => {
          if (peer.signalingState !== 'stable') return;
          const offer = await peer.createOffer();
          await peer.setLocalDescription(offer);
          socket.emit('offer', offer);
        });
        socket.on('offer', async (offer) => {
          await peer.setRemoteDescription(offer);
          for (const candidate of queuedCandidates.splice(0)) await peer.addIceCandidate(candidate);
          const answer = await peer.createAnswer();
          await peer.setLocalDescription(answer);
          socket.emit('answer', answer);
        });
        socket.on('answer', async (answer) => {
          if (peer.signalingState === 'have-local-offer') {
            await peer.setRemoteDescription(answer);
            for (const candidate of queuedCandidates.splice(0)) await peer.addIceCandidate(candidate);
          }
        });
        socket.on('ice-candidate', async (candidate) => {
          if (peer.remoteDescription) await peer.addIceCandidate(candidate);
          else queuedCandidates.push(candidate);
        });
        socket.on('peer-left', () => setStatus('Clinician disconnected'));
      } catch {
        setError('Camera or microphone access is needed for a video consultation. Check browser permissions and try again.');
      }
    }
    start();
    return () => {
      active = false;
      socket?.disconnect();
      peer?.close();
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [token]);

  function toggleMute() {
    const tracks = localVideo.current?.srcObject?.getAudioTracks() || [];
    tracks.forEach((track) => { track.enabled = muted; });
    setMuted(!muted);
  }

  return (
    <main className="call-page">
      <header className="call-header"><div className="brand"><span className="brand-mark"><Heart size={17} fill="currentColor" /></span> dermconnect</div><div className="call-secure"><span className="live-dot" /> Private video consultation</div><button className="button button-quiet" onClick={onLeave}><X size={17} /> Leave call</button></header>
      <div className="call-content">
        <div className="call-title"><p className="eyebrow">DERMATOLOGY CONSULTATION</p><h1>Your care conversation</h1><p>{status}</p></div>
        {contact && <div className="call-patient-contact"><div><strong>Patient contact</strong><span>{contact.name}</span></div>{contact.mobileNumber ? <a href={`tel:${contact.mobileNumber}`}><Phone size={15} /> {contact.mobileNumber}</a> : <span className="call-no-phone">No mobile number on file</span>}</div>}
        {error && <div className="alert alert-error">{error}</div>}
        <div className="video-grid">
          <div className="video-tile video-remote">{!remoteConnected && <div className="video-wait"><div className="wait-icon"><Video size={24} /></div><h3>{error ? 'Video unavailable' : 'Waiting for the other participant'}</h3><p>{error || 'Keep this page open while the clinician joins.'}</p></div>}<video ref={remoteVideo} autoPlay playsInline /><span className="video-label">Clinician</span></div>
          <div className="video-tile video-local"><video ref={localVideo} autoPlay playsInline muted /><span className="video-label">You</span></div>
        </div>
        <div className="call-controls"><button className={`call-control ${muted ? 'control-active' : ''}`} onClick={toggleMute}>{muted ? <MicOff size={20} /> : <Mic size={20} />}<span>{muted ? 'Unmute' : 'Mute'}</span></button><button className="call-control call-end" onClick={onLeave}><Phone size={20} /><span>End call</span></button></div>
        <p className="call-privacy"><LockKeyhole size={14} /> Video is peer-to-peer. DermConnect does not record calls.</p>
      </div>
    </main>
  );
}

function App() {
  const user = guestUser;
  const [activeTab, setActiveTab] = useState('overview');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [doctors, setDoctors] = useState([]);
  const [loadingDoctors, setLoadingDoctors] = useState(false);
  const [error, setError] = useState('');
  const [locationUsed, setLocationUsed] = useState(false);
  const [selectedImage, setSelectedImage] = useState('');
  const [cameraOn, setCameraOn] = useState(false);
  const previewVideo = useRef(null);
  const previewStream = useRef(null);

  useEffect(() => {
    loadDoctors();
  }, []);

  useEffect(() => () => {
    previewStream.current?.getTracks().forEach((track) => track.stop());
  }, []);

  useEffect(() => () => {
    if (selectedImage.startsWith('blob:')) URL.revokeObjectURL(selectedImage);
  }, [selectedImage]);

  async function loadDoctors(location) {
    setLoadingDoctors(true);
    try {
      const query = location ? `?lat=${location.latitude}&lng=${location.longitude}` : '';
      const result = await api(`/doctors${query}`);
      setDoctors(result.doctors);
      setLocationUsed(result.location_used);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoadingDoctors(false);
    }
  }

  function locateDoctors() {
    if (!navigator.geolocation) {
      setError('Location is not supported by this browser. You can still browse the sample directory.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => loadDoctors({ latitude: coords.latitude, longitude: coords.longitude }),
      () => setError('Location permission was not granted. You can still browse the sample directory.'),
      { enableHighAccuracy: false, timeout: 10000 },
    );
  }

  function chooseImage(file) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Choose an image file to preview.');
      return;
    }
    setSelectedImage(URL.createObjectURL(file));
    setError('');
  }

  async function startPreviewCamera() {
    try {
      previewStream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (previewVideo.current) previewVideo.current.srcObject = previewStream.current;
      setCameraOn(true);
      setError('');
    } catch {
      setError('Camera permission is unavailable. You can upload a photo instead.');
    }
  }

  function capturePreview() {
    const video = previewVideo.current;
    if (!video?.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    setSelectedImage(canvas.toDataURL('image/jpeg', 0.85));
    previewStream.current?.getTracks().forEach((track) => track.stop());
    setCameraOn(false);
  }

  const navItems = [
    { id: 'overview', label: 'Overview', icon: Sparkles },
    { id: 'doctors', label: 'Find a dermatologist', icon: Stethoscope },
  ];

  function renderOverview() {
    return (
      <>
        <section className="welcome-row">
          <div><p className="eyebrow">{new Date().toLocaleDateString(undefined, { weekday: 'long' }).toUpperCase()}, YOUR SKIN HEALTH JOURNEY</p><h1>Good to see you, {user.name.split(' ')[0]} <span className="wave">✦</span></h1><p className="welcome-copy">A little care goes a long way. What would you like to do today?</p></div>
          <div className="welcome-decoration"><div className="sun-disc"><Sparkles size={28} /></div><span className="sun-leaf leaf-one" /><span className="sun-leaf leaf-two" /></div>
        </section>
        <section className="dashboard-grid">
          <article className="feature-card scan-feature">
            <div className="feature-top"><span className="feature-icon"><Camera size={19} /></span><span className="feature-label">SKIN CHECK-IN</span></div>
            <h2>Notice something new?</h2><p>Keep a private visual note or ask a general skin-care question. A photo is not analyzed or sent to the server.</p>
            <div className="image-preview">
              {cameraOn ? <video ref={previewVideo} autoPlay playsInline muted /> : selectedImage ? <img src={selectedImage} alt="Private skin-care check-in preview" /> : <div className="preview-placeholder"><div className="preview-sun"><Sparkles size={22} /></div><span>Your private photo preview</span><small>Stored only in this browser session</small></div>}
            </div>
            <div className="feature-actions">
              {cameraOn ? <button className="button button-primary" onClick={capturePreview}><Camera size={16} /> Capture photo</button> : <button className="button button-soft" onClick={startPreviewCamera}><Camera size={16} /> Use camera</button>}
              <label className="button button-soft upload-button"><Upload size={16} /> Upload photo<input type="file" accept="image/*" onChange={(event) => chooseImage(event.target.files?.[0])} /></label>
            </div>
          </article>
          <article className="feature-card connect-feature">
            <div className="feature-top"><span className="feature-icon feature-icon-green"><Stethoscope size={19} /></span><span className="feature-label">PERSONALIZED CARE</span></div>
            <h2>A dermatologist, closer to you.</h2><p>Explore nearby skin specialists, their experience, and consultation fees.</p>
            <div className="doctor-peek">
              {doctors.slice(0, 3).map((doctor, index) => <div className="peek-person" key={doctor.id} style={{ zIndex: 4 - index, marginLeft: index ? -12 : 0 }}><Avatar name={doctor.name} /></div>)}
              <div className="peek-caption"><strong>{doctors.length || '—'} specialists</strong><span>in the directory</span></div>
            </div>
            <button className="button button-primary" onClick={() => setActiveTab('doctors')}>Browse dermatologists <ArrowRight size={16} /></button>
            <div className="feature-footnote"><ShieldCheck size={14} /> Browse provider information and fees</div>
          </article>
        </section>
        <section className="safety-strip"><span className="safety-symbol"><CircleHelp size={18} /></span><div><strong>A gentle reminder</strong><p>Online tools can't diagnose skin conditions. If symptoms are severe, rapidly worsening, or concerning, seek medical care promptly.</p></div></section>
      </>
    );
  }

  function renderDoctors() {
    return (
      <section className="content-section">
        <div className="section-heading-row"><div><p className="eyebrow">CARE, WITH A HUMAN TOUCH</p><h1>Find your dermatologist</h1><p>Browse provider profiles and compare consultation fees. Booking is not available in browse-only mode.</p></div><button className="button button-soft" onClick={locateDoctors}><LocateFixed size={16} /> {locationUsed ? 'Refresh my location' : 'Use my location'}</button></div>
        <div className="location-note"><MapPin size={15} /> {locationUsed ? 'Showing providers ordered by distance. Your location is used only for this search.' : 'Allow location access to sort providers by distance. You can browse without sharing your location.'}</div>
        <div className="doctor-grid">{loadingDoctors ? <div className="empty-state"><div className="spinner" /> Finding providers…</div> : doctors.map((doctor) => <DoctorCard doctor={doctor} key={doctor.id} />)}</div>
        <p className="sample-note"><CircleHelp size={14} /> Provider profiles shown are sample directory entries. Confirm credentials, availability, and suitability with the provider before care.</p>
      </section>
    );
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileMenu ? 'sidebar-open' : ''}`}>
        <div className="brand"><span className="brand-mark"><Heart size={18} fill="currentColor" /></span> dermconnect</div>
        <div className="sidebar-label">YOUR SPACE</div>
        <nav className="side-nav">{navItems.map(({ id, label, icon: Icon }) => <button key={id} className={`nav-item ${activeTab === id ? 'nav-active' : ''}`} onClick={() => { setActiveTab(id); setMobileMenu(false); }}><Icon size={18} /><span>{label}</span></button>)}</nav>
        <div className="sidebar-bottom">
          <div className="sidebar-help"><div className="help-mark"><Heart size={16} /></div><strong>Here for your skin</strong><p>Small steps toward feeling good in your skin.</p><span className="sidebar-browse-label">Browse care providers anytime.</span></div>
          <div className="account-row"><Avatar name={user.name} /><div className="account-info"><strong>{user.name}</strong><span>Guest browsing</span></div></div>
        </div>
      </aside>
      {mobileMenu && <button className="mobile-overlay" onClick={() => setMobileMenu(false)} aria-label="Close menu" />}
      <main className="main-area">
        <header className="topbar"><button className="mobile-menu-button icon-button" onClick={() => setMobileMenu(true)} aria-label="Open menu"><Menu size={20} /></button><div className="breadcrumb"><span>My care</span><ChevronDown size={13} /><strong>{navItems.find((item) => item.id === activeTab)?.label}</strong></div><div className="topbar-right"><span className="topbar-status"><span /> Browse-only access</span><Avatar name={user.name} /></div></header>
        <div className="page-content">
          <div className="guest-banner"><Sparkles size={16} /><span>Browse the dashboard and dermatologist directory. Booking and patient account features are not available here.</span></div>
          {error && <div className="alert alert-error"><CircleHelp size={16} />{error}<button className="alert-close" onClick={() => setError('')} aria-label="Dismiss"><X size={15} /></button></div>}
          {activeTab === 'overview' && renderOverview()}
          {activeTab === 'doctors' && renderDoctors()}
          <footer className="page-footer"><span>© 2026 DermConnect</span><span>Provider directory browsing</span><span>Not for emergencies</span></footer>
        </div>
      </main>
    </div>
  );
}

export default App;

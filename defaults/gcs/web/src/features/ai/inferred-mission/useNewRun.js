// The Inferred Mission page's new-run form: live observation of a streaming
// camera, or analysis of an uploaded MP4, with the run's optional settings.
//
// The camera list is polled every 2 s while the tab is shown. startBody()
// gives the body that starts the run.
import { useEffect, useState } from 'react';
import * as api from './api.js';
import { videoSectionCount } from './runReport.js';

const POLL_MS = 2000;
// A camera that has sent nothing for this long is no longer listed.
const STREAM_STALE_MS = 30_000;

// busy, task and showError come from useInferredMission.
export function useNewRun({ activeTab, config, busy, task, showError }) {
    const [source, setSource] = useState('live');
    const [streams, setStreams] = useState([]);
    const [producer, setProducer] = useState('');
    const [takeoff, setTakeoff] = useState('');
    const [videoTakeoff, setVideoTakeoff] = useState('');
    const [historyMode, setHistoryMode] = useState('');
    const [sectionMode, setSectionMode] = useState('');
    const [detectors, setDetectors] = useState([]);
    const [detector, setDetector] = useState('');
    const [localDetector, setLocalDetector] = useState('');
    const [asset, setAsset] = useState(null);
    const [progress, setProgress] = useState(null);
    const videoMode = source === 'uploaded_video';
    const selectedCamera = streams.find((stream) => stream.producer === producer);
    const cameraVehicle = videoMode ? undefined : selectedCamera?.vehicle;

    useEffect(() => {
        if (!activeTab) return undefined;
        const controller = new AbortController();
        let timer;
        async function poll() {
            const { data: rows, error } = await api.listStreams(controller.signal);
            if (!controller.signal.aborted)
                setStreams(
                    error
                        ? []
                        : rows.filter(
                              (row) => row.kind === 'video' && Date.now() - Date.parse(row.last_seen) < STREAM_STALE_MS,
                          ),
                );
            if (!controller.signal.aborted) timer = setTimeout(poll, POLL_MS);
        }
        poll();
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [activeTab]);

    // A new camera means a new vehicle, with its own detectors.
    useEffect(() => {
        setDetector('');
        setLocalDetector('');
        if (!cameraVehicle) {
            setDetectors([]);
            return undefined;
        }
        const controller = new AbortController();
        api.listDetectors(cameraVehicle, controller.signal).then(({ data: rows, error }) => {
            if (controller.signal.aborted) return;
            if (error) {
                setDetectors([]);
                showError(error);
            } else setDetectors(rows);
        });
        return () => controller.abort();
    }, [cameraVehicle, showError]);

    function chooseFile(file) {
        if (!file || busy) return;
        task(async () => {
            setAsset(null);
            setVideoTakeoff('');
            setProgress(0);
            try {
                setAsset(await api.uploadVideo(file, setProgress));
            } finally {
                setProgress(null);
            }
        });
    }

    // The body that starts the run; throws when no camera is selected for a
    // live run.
    function startBody(planningContext) {
        const body = { source_type: source, planning_context: planningContext };
        if (historyMode) body.history_mode = historyMode;
        if (sectionMode) body.section_mode = sectionMode;
        if (videoMode) {
            body.video_asset_id = asset.id;
            if (videoTakeoff !== '') body.video_takeoff_offset = Number(videoTakeoff);
        } else {
            if (!selectedCamera) throw new Error('Select a streaming camera.');
            body.vehicle_id = selectedCamera.vehicle;
            body.producer = selectedCamera.producer;
            if (detector) body.detector = detector;
            if (localDetector) body.local_detector = localDetector;
            if (takeoff) body.flight_started_at = new Date(takeoff).getTime() / 1000;
        }
        return body;
    }

    const sectionSeconds = config?.settings.section_seconds ?? 15;
    const defaultSectionMode = config?.settings.section_mode ?? 'non_overlapping';
    const sourceReady = config?.media_available && (videoMode ? asset : selectedCamera);
    const liveTarget = selectedCamera ? `Camera: ${selectedCamera.producer}` : 'Select a streaming camera to observe.';
    const videoTarget = asset?.name || (progress == null ? 'Choose an MP4 to analyze.' : 'Preparing video…');
    return {
        source,
        setSource,
        videoMode,
        streams,
        producer,
        setProducer,
        selectedCamera,
        detectors,
        evidenceDetectors: detectors.filter((option) => option.evidence),
        detector,
        setDetector,
        localDetector,
        setLocalDetector,
        takeoff,
        setTakeoff,
        videoTakeoff,
        setVideoTakeoff,
        historyMode,
        setHistoryMode,
        sectionMode,
        setSectionMode,
        defaultSectionMode,
        asset,
        progress,
        chooseFile,
        videoSections: asset && videoSectionCount(asset.duration, sectionSeconds, sectionMode || defaultSectionMode),
        canStart: Boolean(!busy && config?.configured && sourceReady),
        startTarget: videoMode ? videoTarget : liveTarget,
        startBody,
    };
}

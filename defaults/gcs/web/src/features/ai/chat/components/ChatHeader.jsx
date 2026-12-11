import { useEffect, useState } from 'react';
import { Button } from 'primereact/button';
import { Tag } from 'primereact/tag';
import { Tooltip } from 'primereact/tooltip';
import { ASSISTANT_NAME } from '../data/constants.js';
import { fetchChatStatus } from '../../api.js';

// Top bar of the chat window

// Live: active LLM provider has a non-empty API key (provider shown on hover).
// Offline: backend unreachable, or the configured provider has no API key.
function ChatHeader({ active = true, title, onClear, canClear }) {
    const [llmStatus, setLlmStatus] = useState(null);
    const [offline, setOffline] = useState(false);

    useEffect(() => {
        if (!active) return undefined;
        const controller = new AbortController();
        fetchChatStatus(controller.signal).then(({ data, error, aborted }) => {
            if (aborted || controller.signal.aborted) return;
            if (error) {
                setOffline(true);
                return;
            }
            setLlmStatus(data);
            setOffline(false);
        });
        return () => controller.abort();
    }, [active]);

    const showLive = Boolean(llmStatus?.configured);
    const showNoKey = Boolean(llmStatus) && !llmStatus.configured;
    const temperature = llmStatus?.temperature;
    const modelDetails = llmStatus?.model
        ? `${llmStatus.model}${temperature != null && temperature !== '' ? ` · temperature ${temperature}` : ''}`
        : '';
    const providerTip = llmStatus
        ? `Using ${llmStatus.label}${modelDetails ? ` (${modelDetails})` : ''}`
        : '';
    const noKeyTip = llmStatus?.label
        ? `No API key configured for ${llmStatus.label}`
        : 'No API key configured';

    return (
        <div className="se-chat-header">
            <div className="se-chat-header__title">
                <i className="pi pi-comments mr-2" />
                <span className="se-chat-header__name">{title || ASSISTANT_NAME}</span>
                {offline && (
                    <>
                        <Tag
                            id="se-chat-live-tag"
                            value="Offline"
                            severity="danger"
                            className="ml-2 se-chat-live-tag"
                        />
                        <Tooltip
                            target="#se-chat-live-tag"
                            content="Chat backend is unreachable"
                            position="bottom"
                        />
                    </>
                )}
                {!offline && showNoKey && (
                    <>
                        <Tag
                            id="se-chat-live-tag"
                            value="Offline"
                            severity="danger"
                            className="ml-2 se-chat-live-tag"
                        />
                        <Tooltip
                            target="#se-chat-live-tag"
                            content={noKeyTip}
                            position="bottom"
                        />
                    </>
                )}
                {!offline && modelDetails && <span className="se-chat-header__model" title={modelDetails}>{modelDetails}</span>}
                {!offline && showLive && (
                    <>
                        <Tag
                            id="se-chat-live-tag"
                            value="Live"
                            severity="success"
                            className="ml-2 se-chat-live-tag"
                        />
                        <Tooltip
                            target="#se-chat-live-tag"
                            content={providerTip}
                            position="bottom"
                        />
                    </>
                )}
            </div>
            <Button
                label="Clear"
                icon="pi pi-eraser"
                size="small"
                outlined
                disabled={!canClear}
                onClick={onClear}
                tooltip="Clear this conversation"
                tooltipOptions={{ position: 'bottom' }}
            />
        </div>
    );
}

export default ChatHeader;

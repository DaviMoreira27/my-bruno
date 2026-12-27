import { useEffect, useRef, useState } from 'react';
import { useDispatch } from 'react-redux';
import toast from 'react-hot-toast';
import { IconShieldCheck, IconCode, IconAlertTriangle } from '@tabler/icons';
import Popover from 'ui/Popover';
import { describeEnvironment, getAttentionMode } from 'utils/attention-mode';
import { saveCollectionSecurityConfig } from 'providers/ReduxStore/slices/collections/actions';
import StyledWrapper from './StyledWrapper';
import Tooltip from 'ui/Tooltip';

const SANDBOX_OPTIONS = [
  {
    key: 'safe',
    label: 'Safe Mode',
    description: 'JavaScript code is executed in a secure sandbox and cannot access your filesystem or execute system commands.',
    icon: IconShieldCheck,
    recommended: true
  },
  {
    key: 'developer',
    label: 'Developer Mode',
    description: 'JavaScript code has access to the filesystem, can execute system commands and access sensitive information.',
    icon: IconCode,
    warning: 'Use only if you trust the authors of the collection',
    recommended: false
  }
];

const JsSandboxMode = ({ collection }) => {
  const dispatch = useDispatch();
  const dropdownRef = useRef(null);
  const [selectedMode, setSelectedMode] = useState(collection?.securityConfig?.jsSandboxMode || 'safe');

  useEffect(() => {
    setSelectedMode(collection?.securityConfig?.jsSandboxMode || 'safe');
  }, [collection?.securityConfig?.jsSandboxMode]);

  const attentionMode = getAttentionMode(collection);
  const sandboxLabel = selectedMode === 'developer' ? 'Developer Mode' : 'Safe Mode';
  const attentionLabel = attentionMode.environmentName
    ? `Attention Mode (environment: ${attentionMode.environmentName})`
    : 'Attention Mode';

  const toggleAttentionMode = () => {
    dispatch(saveCollectionSecurityConfig(collection.uid, { attentionMode: !attentionMode.isCollectionEnabled })).catch((err) => {
      console.error(err);
      toast.error('Failed to update Attention Mode');
    });
  };

  const onDropdownCreate = (instance) => {
    dropdownRef.current = instance;
  };

  const closeDropdown = () => {
    dropdownRef.current?.hide();
  };

  const handleKeyDown = (e) => {
    if (e && e.key === 'Escape') {
      closeDropdown();
    }
  };

  const handleModeChange = (mode) => {
    if (!collection?.uid || mode === selectedMode) {
      return;
    }

    dispatch(
      saveCollectionSecurityConfig(collection.uid, {
        jsSandboxMode: mode
      })
    )
      .then(() => {
        setSelectedMode(mode);
      })
      .catch((err) => {
        console.error(err);
        toast.error('Failed to update sandbox mode');
      });
  };

  const renderOption = (option) => {
    const OptionIcon = option.icon;
    const isActive = selectedMode === option.key;

    return (
      <button
        type="button"
        key={option.key}
        className={`sandbox-option ${option.key}-mode ${isActive ? 'active' : ''}`}
        onClick={() => handleModeChange(option.key)}
        role="menuitemradio"
        aria-checked={isActive}
        data-testid={`sandbox-mode-${option.key}`}
      >

        <div className="dropdown-label">
          <div className="sandbox-option-title">
            <div className="sandbox-option-radio">
              <input
                type="radio"
                name="sandbox-mode"
                value={option.key}
                checked={isActive}
              />
            </div>
            <OptionIcon size={24} strokeWidth={1.5} />
            {option.label}
            {option.recommended && <span className="recommended-badge">Recommended</span>}
          </div>
          {option.warning && (<div><span className="developer-mode-warning">{option.warning}</span></div>)}
          <div className="sandbox-option-description">{option.description}</div>
        </div>
      </button>
    );
  };

  const triggerIcon = (
    <div>
      <Tooltip content={attentionMode.isEnabled ? `${sandboxLabel} · ${attentionLabel}` : sandboxLabel} place="bottom">
        <div className={`sandbox-icon ${selectedMode === 'developer' ? 'developer-mode' : 'safe-mode'} ${attentionMode.isEnabled ? 'with-attention' : ''}`} data-testid="sandbox-mode-selector">
          {selectedMode === 'developer' ? <IconCode size={14} strokeWidth={2} /> : <IconShieldCheck size={14} strokeWidth={2} />}
          {attentionMode.isEnabled && (
            <IconAlertTriangle className="attention-icon" size={14} strokeWidth={2} data-testid="attention-mode-indicator" />
          )}
        </div>
      </Tooltip>
    </div>
  );

  return (
    <StyledWrapper className="flex" onKeyDown={handleKeyDown}>
      <Popover onCreate={onDropdownCreate} icon={triggerIcon} placement="bottom-start">
        <div className="sandbox-dropdown">
          <div className="sandbox-header">JavaScript Sandbox</div>
          {SANDBOX_OPTIONS.map(renderOption)}
          <div className="sandbox-header">Before sending</div>
          <label className="sandbox-option attention-mode">
            <div className="dropdown-label">
              <div className="sandbox-option-title">
                <input
                  type="checkbox"
                  checked={attentionMode.isCollectionEnabled}
                  onChange={toggleAttentionMode}
                  data-testid="attention-mode-toggle"
                />
                <IconAlertTriangle size={24} strokeWidth={1.5} />
                Attention Mode
              </div>
              <div className="sandbox-option-description">
                Shows the URL, headers and body of every request and sends it only after you type "confirmar".
                In Developer Mode, requests a script makes with its own HTTP library are not covered.
              </div>
              {attentionMode.environmentName && (
                <div className="attention-reason" data-testid="attention-mode-environment-reason">
                  On because of the environment {describeEnvironment(attentionMode.environmentName, attentionMode.markedBy)}.
                </div>
              )}
            </div>
          </label>
        </div>
      </Popover>
    </StyledWrapper>
  );
};

export default JsSandboxMode;

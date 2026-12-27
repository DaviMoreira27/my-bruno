import styled from 'styled-components';

const StyledWrapper = styled.div`
  .target {
    word-break: break-all;
    font-family: monospace;
  }

  .reason {
    margin-bottom: 0.5rem;
    color: ${(props) => props.theme.colors.text.muted};
  }

  .method {
    font-weight: 600;
    color: ${(props) => props.theme.status.warning.text};
  }

  .section-title {
    display: block;
    font-weight: 600;
    margin: 0.75rem 0 0.25rem;
  }

  pre {
    max-height: 12rem;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-all;
    padding: 0.5rem;
    border: 1px solid ${(props) => props.theme.border.border1};
    border-radius: ${(props) => props.theme.border.radius.base};
  }
`;

export default StyledWrapper;

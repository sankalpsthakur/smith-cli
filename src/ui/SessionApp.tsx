import React, { useEffect, useState } from 'react';
import { Box, Text, useApp } from 'ink';

export function SessionApp(props: {
  plan: any;
  onAdvance: () => void;
  streamingLines: string[];
  mode: 'plan' | 'execute';
}) {
  const { exit } = useApp();
  const [hint, setHint] = useState('Press Shift+Tab to execute (or auto)');

  useEffect(() => {
    const onData = (data: Buffer) => {
      const s = data.toString('utf8');
      if (s.includes('\u001b[Z')) props.onAdvance();
    };
    process.stdin.setRawMode?.(true);
    process.stdin.on('data', onData);
    return () => {
      process.stdin.off('data', onData);
      process.stdin.setRawMode?.(false);
    };
  }, []);

  return (
    <Box flexDirection="column">
      <Box borderStyle="round" borderColor="cyan" padding={1} flexDirection="column">
        <Text color="cyan">Smith Session</Text>
        <Text>
          Mode: <Text color="yellow">{props.mode.toUpperCase()}</Text>
        </Text>
      </Box>
      <Box marginTop={1}>
        <Box flexDirection="column" width="50%" paddingRight={1}>
          <Text color="green">Plan</Text>
          <Text>{JSON.stringify(props.plan, null, 2)}</Text>
          <Text dimColor>{hint}</Text>
        </Box>
        <Box flexDirection="column" width="50%" paddingLeft={1}>
          <Text color="magenta">Execution Stream</Text>
          {props.streamingLines.slice(-20).map((l, i) => (
            <Text key={i}>{l}</Text>
          ))}
        </Box>
      </Box>
    </Box>
  );
}

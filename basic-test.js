import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

// Custom metrics for detailed monitoring
const connectionErrors = new Counter('websocket_connection_errors');
const messagesSent = new Counter('websocket_messages_sent');
const messagesReceived = new Counter('websocket_messages_received');
const connectionDuration = new Trend('websocket_connection_duration');

export const options = {
  // Basic functionality test - single user
  stages: [
    { duration: '30s', target: 1 },  // Single connection for 30 seconds
    { duration: '10s', target: 0 },  // Graceful shutdown
  ],
  thresholds: {
    'websocket_connection_errors': ['count<1'],
    'websocket_messages_sent': ['count>5'],
    'websocket_messages_received': ['count>5'],
  },
};

export default function () {
  const url = 'http://localhost:8080/ws';
  const params = { tags: { my_tag: 'basic_test' } };
  
  // Track connection start time
  const startTime = Date.now();
  
  const res = ws.connect(url, params, function (socket) {
    
    // Connection established
    const connectionTime = Date.now() - startTime;
    connectionDuration.add(connectionTime);
    
    console.log(`Connected to WebSocket server in ${connectionTime}ms`);
    
    // Set up message handler
    socket.on('open', function () {
      console.log('WebSocket connection opened');
      
      // Send add user message
      socket.send(JSON.stringify({
        destination: '/app/addUser',
        body: `TestUser_${__VU}_${Math.random().toString(36).substr(2, 9)}`
      }));
    });
    
    socket.on('message', function (message) {
      console.log(`Received message: ${message}`);
      messagesReceived.add(1);
    });
    
    socket.on('error', function (e) {
      console.log('WebSocket error:', e);
      connectionErrors.add(1);
    });
    
    socket.on('close', function () {
      console.log('WebSocket connection closed');
    });
    
    // Send test messages
    for (let i = 0; i < 5; i++) {
      sleep(2);
      const testMessage = `Test message ${i + 1} from VU ${__VU}`;
      
      // Send message (simulating STOMP format)
      socket.send(JSON.stringify({
        destination: '/app/sendMessage',
        body: testMessage
      }));
      
      messagesSent.add(1);
      console.log(`Sent: ${testMessage}`);
    }
    
    // Keep connection alive for a bit
    sleep(5);
  });
  
  check(res, {
    'WebSocket connection established': (r) => r && r.status === 101,
  });
}
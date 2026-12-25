Feature: Managed-Bedrock dispatch through a customer VPC endpoint

  # Implemented in the Go gateway service (services/aigateway), out of scope
  # for the TS feature-parity check. Scenarios bind to Go _test.go tests.
  #
  # Some customers grant LangWatch managed Bedrock access through their own
  # PrivateLink VPC endpoint, and their IAM role only authorizes model
  # invocation when the request arrives via that endpoint. The gateway's
  # default Bedrock path sends requests to the public AWS endpoint, which the
  # customer's role rejects. When a Bedrock credential carries a runtime
  # endpoint, the gateway must send and sign the request for that endpoint so
  # the call traverses the customer's VPC endpoint and is authorized.

  Rule: A Bedrock credential carrying a runtime endpoint routes through it

    @integration
    Scenario: Chat request reaches and is signed for the customer endpoint
      Given a managed Bedrock credential that carries a runtime VPC endpoint
      When a chat request is dispatched for that credential
      Then the request is sent to the customer endpoint, not the public AWS endpoint
      And the response is returned as a normal chat completion

  Rule: A managed Bedrock row reaches the gateway with its endpoint on the Bedrock credential

    # Hosted gateways refuse a base URL that is plain http or resolves to a
    # private address. A managed row's private endpoint is both, so it rides
    # the Bedrock runtime endpoint field, which has its own amazonaws.com check.

    @unit
    Scenario: The config bundle keeps a Bedrock row's runtime endpoint on the credential
      Given a Bedrock slot in the config bundle that names a runtime endpoint
      When the gateway reads the slot
      Then the credential carries the runtime endpoint
      And it carries no base URL

    @unit
    Scenario: A hosted gateway admits a private runtime endpoint it refuses as a base URL
      Given a gateway that blocks private addresses and requires https for customer endpoints
      And a managed Bedrock credential naming a plain-http PrivateLink endpoint as its runtime endpoint
      When the gateway checks the credential before dispatch
      Then the credential passes and dispatch goes through that endpoint
      And the same endpoint sent as a base URL is refused

  Rule: Bedrock without a managed endpoint is unaffected

    @integration
    Scenario: A Bedrock credential without a runtime endpoint stays on the default path
      Given a Bedrock credential with no runtime endpoint configured
      When the gateway resolves the runtime endpoint for that credential
      Then no endpoint is resolved so dispatch stays on the default Bedrock path

  Rule: OpenAI models on Bedrock are served with plain model invocation access

    # OpenAI models on Bedrock (gpt-5.x through the global.openai.* inference
    # profiles, gpt-oss) are also served by a second endpoint, bedrock-mantle,
    # which needs its own IAM permission. A Bedrock credential is normally
    # granted bedrock:InvokeModel only, so the gateway serves these models
    # through the Converse API on the regional runtime endpoint.

    @integration
    Scenario: OpenAI models on Bedrock are served through Converse with InvokeModel access
      Given a Bedrock credential with no runtime endpoint and InvokeModel access only
      When a chat request for "global.openai.gpt-5.5" is dispatched for that credential
      Then the request is sent to the regional Bedrock runtime endpoint through Converse
      And it is not sent to the bedrock-mantle endpoint
      And other Bedrock models stay on the default path

    # OpenAI models on Converse take the Responses API shape for structured
    # output: gpt-5.5 ignores a chat-completions response_format and gpt-6
    # refuses it as an unknown parameter.
    @unit
    Scenario: Structured output on an OpenAI model on Bedrock is enforced through Converse
      Given a chat request for "global.openai.gpt-5.5" with a json_schema response format
      When the Converse request is built
      Then the schema is sent as text.format
      And a json_schema for gpt-oss, which does not enforce it, is refused

  Rule: The conversation reaches Converse in the turn order it requires

    # Converse allows only user and assistant messages, in alternation, and
    # every tool result answering one assistant turn must sit in the next user
    # message. A chat-completions conversation sends one tool message per
    # result, so the mapping merges them. Converse refused the second result
    # of a parallel tool call otherwise ("Expected toolResult blocks at
    # messages.2.content for the following Ids: call_b2").

    @unit
    Scenario: Results of parallel tool calls answer the assistant turn in one user message
      Given an assistant turn that made two tool calls and the two tool results that answer them
      When the Converse request is built
      Then both tool results sit in one user message, in the order they were sent

    @unit
    Scenario: User text right after tool results joins their user message
      Given a tool result followed by a user message
      When the Converse request is built
      Then the user text follows the tool result in the same user message

    @unit
    Scenario: Consecutive same-role messages merge into one Converse message
      Given two user messages in a row and two assistant messages in a row
      When the Converse request is built
      Then each pair becomes one message carrying both contents

    @unit
    Scenario: Assistant text comes before its tool uses
      Given an assistant message with text and two tool calls
      When the Converse request is built
      Then the assistant message carries the text first and then both tool uses

    @unit
    Scenario: Numbers in a tool call's arguments stay numbers
      Given a Converse answer that calls a tool with a whole number, a fraction and a nested number
      When the answer is mapped back for the caller
      Then the tool call's arguments hold each of them as a JSON number, never as a string

    @unit
    Scenario: An empty assistant message does not leave two user messages adjacent
      Given an assistant message with no content between two user messages
      When the Converse request is built
      Then the empty message is dropped and the two user messages merge

    @unit
    Scenario: A system message mid-conversation joins the system prompt
      Given a system message between two user messages
      When the Converse request is built
      Then its text joins the system prompt and the two user messages merge

    @unit
    Scenario: A tool result with no output still carries a content block
      Given a tool result whose content is empty
      When the Converse request is built
      Then the tool result carries one empty text block, since Converse requires its content

    @unit
    Scenario: An image in a user message reaches the model
      Given a user message with text, an inline image and more text
      When the Converse request is built
      Then the image is sent as bytes between the two texts

    @unit
    Scenario: An image Converse cannot take is a bad request
      Given a user message whose image has an unsupported type or a private address
      When the Converse request is built
      Then the request is refused as a bad request that says why

    @unit
    Scenario: A file in a user message reaches the model
      Given a user message with a PDF or a text file, as a data URL, base64 or plain text
      When the Converse request is built
      Then the file is sent as a document with its format and a name Converse accepts

    # A file may carry its text instead of base64, and a short text such as
    # "OK" or "test" is valid base64 too.
    @unit
    Scenario: Text that could be base64 is read the way it was meant
      Given a file without a data URL, of a text type or of a type Converse does not know
      When its data is read
      Then base64 of a readable text is decoded
      And data under 16 characters is decoded only when it ends in padding
      And any other data of a text type is sent as it was given, such as a word or a list of hashes
      And a file of an unknown type is sent as text only when it cannot be base64

    @unit
    Scenario: An Anthropic document is read as its source states
      Given a chat or /v1/messages request with a short document whose source type is base64, and one whose source type is text
      When the gateway sends it to Bedrock, with or without a private endpoint
      Then the base64 is decoded, also when it holds text that is not ASCII
      And the text is sent as it is, also when it looks like base64

    # Bedrock refuses a request that uses one document name twice, or that has
    # a user message with a document and no text.
    @unit
    Scenario: Two files with the same name are both sent
      Given a conversation with several files under one name or none, in one message or several
      When the Converse request is built
      Then each repeated name gets a number, in message order, within the length Converse takes

    @unit
    Scenario: A file sent without text goes with a line of text
      Given a user message with a file and no text
      When the Converse request is built
      Then a line of text stands before the file

    @unit
    Scenario: An image or a file in a tool result reaches the model
      Given a tool result with text, an image and a PDF, for a Claude model
      When the Converse request is built
      Then the tool result carries all three in order

    # Bedrock takes images from the user on OpenAI models, never from a tool.
    @unit
    Scenario: An image in a tool result is lifted for a model that takes images only from the user
      Given several tool results in one turn, some with images, for an OpenAI model
      When the Converse request is built
      Then every image follows the tool results of its turn, after a line naming its tool call
      And the tool result it came from points to it under the same name
      And on a Nova model, which takes images from a tool but not files, a file is lifted the same way

    # An agent cannot change what its tool returned, so the call goes on and
    # the model is told, instead of answering as if nothing was returned.
    @unit
    Scenario: A tool result attachment the model cannot take is named in its place
      Given a tool result with an attachment the model cannot take or the gateway cannot load
      When the Converse request is built
      Then the tool result names what was left out and says whether another try can help
      And a link is named with its address and not opened, except an image link with an ordinary credential
      And the gateway logs the kind of attachment and the reason

    # The refused turn stays in the agent's history, so every later call would
    # fail too: a damaged PDF, a huge image, more input than the model reads.
    @unit
    Scenario: Bedrock refusing an attachment of a tool result does not fail the conversation
      Given a request with an attachment in a tool result
      When Bedrock refuses it as a bad request or as too large
      Then the gateway sends it once more with those attachments named instead of sent
      And a refusal without such an attachment is returned at once

    @unit
    Scenario: An attachment outside a user message is named in its place
      Given an image or a file in a system or an assistant message
      When the Converse request is built
      Then the message says it was not passed on, since Bedrock takes attachments only from the user

    @unit
    Scenario: A document in a tool result is named where the conversion would lose it
      Given an Anthropic request with a document in a tool result, for a provider other than Bedrock
      When the request is built
      Then the tool result says a file was left out

    @unit
    Scenario: Attachments of an Anthropic request reach the model
      Given an Anthropic request with an image and a PDF in tool results and a document
      When the Converse request is built
      Then all are sent, and a document given by URL is fetched

    @unit
    Scenario: A compacted conversation keeps its summary
      Given an Anthropic request whose history starts from a compaction block
      When the request is built for Bedrock
      Then the assistant turn carries the summary as text
      And a line of the user stands before it when it is the first turn, which Nova models require
      And a history that starts with any other assistant turn is sent as it is

    @unit
    Scenario: A cache marker on an attachment is kept
      Given an Anthropic request with a cache marker on a document or an image of the user
      When the Converse request is built
      Then a cache point follows the attachment
      And a Nova model gets none there, since it refuses one after anything but text

    # Bifrost converts these itself. It drops a document of a tool result, a
    # document link and an image it cannot load, and takes any file without a
    # stated type for a PDF, so the gateway hands it attachments already read.
    @unit
    Scenario: An ordinary Bedrock credential sends the same attachments
      Given a Bedrock credential without a runtime endpoint
      When a chat or an Anthropic request with images and files is dispatched
      Then its attachments are sent, or named, by the same rules
      And a document in a tool result follows the results, for a model that takes documents

    @unit
    Scenario: An attachment Converse cannot take is a bad request that says why
      Given a user message with audio, a file id, an unsupported file type or a link that cannot be loaded
      When the request is built
      Then the request is refused as a bad request that names the part

  Rule: A Bedrock refusal keeps its status

    # The Converse lane wrapped every Bedrock error in a 502 provider_error,
    # so a deterministic 400 ValidationException read as a retryable outage
    # and clients retried it until they gave up.

    @unit
    Scenario: A Bedrock refusal reaches the client under its own status
      Given Bedrock answers a Converse call with a 400 ValidationException
      When the gateway returns the error
      Then it carries status 400 and the error type "ValidationException"

    @unit
    Scenario: A request the SDK refuses to send is a bad request
      Given the Bedrock SDK refuses a Converse request for a missing required field
      When the gateway returns the error
      Then it is a "bad_request", which is neither retried nor failed over

    # A stream already answered 200 has no status to forward, so the status
    # Bedrock gives the exception on a plain call is what the trace records.
    @unit
    Scenario: A mid-stream Bedrock exception names its type and status
      Given a ConverseStream ends with a ThrottlingException
      When the gateway reports the stream error
      Then the error type is "ThrottlingException" and the status is 429
      And an Anthropic client reads it as a rate_limit_error with the exception name in its message

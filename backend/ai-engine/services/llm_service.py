"""ResearchForge AI Engine - Centralized LLM Service Abstraction.

Provides Groq-based LLM integration with model selection, token usage tracking,
structured output parsing, and error handling.
"""

import time
from contextvars import ContextVar
from typing import Type, TypeVar, Optional, Any, Union, List, Dict
from langchain_core.messages import BaseMessage, HumanMessage, SystemMessage
from langchain_groq import ChatGroq

from config.settings import get_settings
from schemas.llm import ModelRole, TokenUsage, LLMResult, LLMStructuredResult
from utils.logger import logger
from utils.security import sanitize_prompt_input

T = TypeVar("T")

_run_model_overrides: ContextVar[Optional[Dict[str, Any]]] = ContextVar(
    "run_model_overrides", default=None
)


class LLMServiceError(Exception):
    """Raised when an LLM call fails."""
    pass


def build_agent_messages(system_prompt: str, user_content: str) -> List[BaseMessage]:
    """Builds a strict two-role message pair separating immutable system instructions from untrusted user/data input."""
    return [
        SystemMessage(content=system_prompt.strip()),
        HumanMessage(content=user_content.strip()),
    ]


class LLMService:
    """Centralized LLM service utilizing Groq with token tracking and structured output."""

    def __init__(self):
        self.settings = get_settings()

    def set_run_overrides(self, overrides: Optional[Dict[str, Any]]):
        """Sets per-async-task model routing overrides and returns a reset token."""
        return _run_model_overrides.set(overrides)

    def reset_run_overrides(self, token: Any) -> None:
        """Restores prior model routing overrides."""
        _run_model_overrides.reset(token)

    def resolve_model_name(self, role: Union[ModelRole, str]) -> str:
        """Resolves the model name based on workspace/run overrides, role defaults, or explicit model ID."""
        if isinstance(role, ModelRole):
            role_val = role.value
        else:
            role_val = str(role).lower()

        overrides = _run_model_overrides.get() or {}

        if role_val in (ModelRole.PRIMARY.value, ModelRole.REASONING.value):
            return overrides.get("synthesis_model") or self.settings.PRIMARY_REASONING_MODEL
        elif role_val == ModelRole.EXTRACTION.value:
            return overrides.get("extraction_model") or self.settings.LIGHTWEIGHT_TASK_MODEL
        elif role_val == ModelRole.LIGHTWEIGHT.value:
            return overrides.get("verification_model") or self.settings.LIGHTWEIGHT_TASK_MODEL
        return str(role)

    def _get_failover_model(self, failed_model: str) -> Optional[str]:
        """Returns a fallback Groq model when automatic failover is enabled."""
        overrides = _run_model_overrides.get() or {}
        if overrides.get("failover_enabled") is False:
            return None
        if failed_model != self.settings.LIGHTWEIGHT_TASK_MODEL:
            return self.settings.LIGHTWEIGHT_TASK_MODEL
        if failed_model != self.settings.PRIMARY_REASONING_MODEL:
            return self.settings.PRIMARY_REASONING_MODEL
        return "llama-3.3-70b-versatile" if failed_model != "llama-3.3-70b-versatile" else None

    def get_client(
        self,
        role: Union[ModelRole, str] = ModelRole.PRIMARY,
        temperature: Optional[float] = None,
        max_retries: Optional[int] = None,
        timeout: Optional[float] = None,
    ) -> ChatGroq:
        """Returns a configured ChatGroq instance."""
        model_name = self.resolve_model_name(role)
        temp = temperature if temperature is not None else self.settings.DEFAULT_LLM_TEMPERATURE
        retries = max_retries if max_retries is not None else self.settings.DEFAULT_LLM_MAX_RETRIES
        req_timeout = timeout if timeout is not None else self.settings.DEFAULT_LLM_TIMEOUT

        return ChatGroq(
            model=model_name,
            api_key=self.settings.GROQ_API_KEY,
            temperature=temp,
            max_retries=retries,
            request_timeout=req_timeout,
        )

    def _extract_usage(self, response: Any, model_name: str) -> TokenUsage:
        """Extracts token usage and estimates costs from LangChain response."""
        usage_meta = getattr(response, "usage_metadata", None) or {}
        resp_meta = getattr(response, "response_metadata", None) or {}
        token_usage_dict = resp_meta.get("token_usage", {})

        prompt_tokens = usage_meta.get("input_tokens") or token_usage_dict.get("prompt_tokens", 0)
        completion_tokens = usage_meta.get("output_tokens") or token_usage_dict.get("completion_tokens", 0)
        total_tokens = usage_meta.get("total_tokens") or token_usage_dict.get("total_tokens", 0)

        details = usage_meta.get("output_token_details", {}) or {}
        reasoning_tokens = details.get("reasoning") or token_usage_dict.get("completion_tokens_details", {}).get("reasoning_tokens")

        rate_per_m = 0.59 if "120b" in model_name.lower() else 0.15
        cost = (total_tokens / 1_000_000.0) * rate_per_m

        return TokenUsage(
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            total_tokens=total_tokens,
            reasoning_tokens=reasoning_tokens,
            estimated_cost_usd=round(cost, 6),
        )

    def _format_messages(self, messages: Union[List[BaseMessage], List[dict], str]) -> List[BaseMessage]:
        """Normalizes input messages into a list of BaseMessage objects with prompt injection defense."""
        if isinstance(messages, str):
            return [HumanMessage(content=sanitize_prompt_input(messages))]
        elif isinstance(messages, list):
            formatted: List[BaseMessage] = []
            for m in messages:
                if isinstance(m, BaseMessage):
                    if isinstance(m, HumanMessage) and isinstance(m.content, str):
                        formatted.append(HumanMessage(content=sanitize_prompt_input(m.content)))
                    else:
                        formatted.append(m)
                elif isinstance(m, dict):
                    role = m.get("role", "user").lower()
                    content = m.get("content", "")
                    if role == "system":
                        formatted.append(SystemMessage(content=content))
                    else:
                        formatted.append(HumanMessage(content=sanitize_prompt_input(content)))
                else:
                    formatted.append(HumanMessage(content=sanitize_prompt_input(str(m))))
            return formatted
        return [HumanMessage(content=sanitize_prompt_input(str(messages)))]

    async def ainvoke(
        self,
        messages: Union[List[BaseMessage], List[dict], str],
        role: Union[ModelRole, str] = ModelRole.PRIMARY,
        temperature: Optional[float] = None,
        max_retries: Optional[int] = None,
        timeout: Optional[float] = None,
    ) -> LLMResult:
        """Asynchronously invokes the LLM, tracks token usage, and measures latency."""
        model_name = self.resolve_model_name(role)
        client = self.get_client(role=model_name, temperature=temperature, max_retries=max_retries, timeout=timeout)
        formatted_msgs = self._format_messages(messages)

        start_time = time.perf_counter()
        try:
            response = await client.ainvoke(formatted_msgs)
            latency_ms = (time.perf_counter() - start_time) * 1000.0
            usage = self._extract_usage(response, model_name)

            content = response.content if isinstance(response.content, str) else str(response.content)
            finish_reason = getattr(response, "response_metadata", {}).get("finish_reason")

            logger.info(
                f"[LLM] Model: {model_name} | Latency: {latency_ms:.1f}ms | Tokens: {usage.total_tokens} (in: {usage.prompt_tokens}, out: {usage.completion_tokens})"
            )

            return LLMResult(
                content=content,
                model=model_name,
                usage=usage,
                latency_ms=round(latency_ms, 2),
                finish_reason=finish_reason,
                raw_response=response,
            )
        except Exception as e:
            fallback_model = self._get_failover_model(model_name)
            if fallback_model:
                logger.warning(f"[LLM Failover] {model_name} failed ({e}); failing over to {fallback_model}")
                try:
                    fb_client = self.get_client(role=fallback_model, temperature=temperature, max_retries=max_retries, timeout=timeout)
                    fb_start = time.perf_counter()
                    fb_resp = await fb_client.ainvoke(formatted_msgs)
                    fb_latency = (time.perf_counter() - fb_start) * 1000.0
                    fb_usage = self._extract_usage(fb_resp, fallback_model)
                    fb_content = fb_resp.content if isinstance(fb_resp.content, str) else str(fb_resp.content)
                    fb_finish = getattr(fb_resp, "response_metadata", {}).get("finish_reason")
                    return LLMResult(
                        content=fb_content,
                        model=fallback_model,
                        usage=fb_usage,
                        latency_ms=round(fb_latency, 2),
                        finish_reason=fb_finish,
                        raw_response=fb_resp,
                    )
                except Exception as fb_err:
                    logger.error(f"[LLM Failover Error] {fallback_model} also failed: {fb_err}")
            latency_ms = (time.perf_counter() - start_time) * 1000.0
            logger.error(f"[LLM Error] Model: {model_name} | Latency: {latency_ms:.1f}ms | Error: {e}")
            raise LLMServiceError(f"LLM invocation failed: {e}") from e

    async def ainvoke_structured(
        self,
        messages: Union[List[BaseMessage], List[dict], str],
        schema: Type[T],
        role: Union[ModelRole, str] = ModelRole.PRIMARY,
        temperature: Optional[float] = None,
        max_retries: Optional[int] = None,
        timeout: Optional[float] = None,
    ) -> LLMStructuredResult[T]:
        """Asynchronously invokes the LLM with structured output parsing and schema validation."""
        model_name = self.resolve_model_name(role)
        client = self.get_client(role=model_name, temperature=temperature, max_retries=max_retries, timeout=timeout)

        # Merge schema JSON instruction into any existing leading SystemMessage for strict boundary preservation
        base_messages = self._format_messages(messages)
        schema_rule = f"Output valid JSON adhering strictly to the {schema.__name__} schema."
        if base_messages and isinstance(base_messages[0], SystemMessage):
            combined_system = SystemMessage(content=f"{base_messages[0].content}\n\n{schema_rule}")
            formatted_msgs = [combined_system] + base_messages[1:]
        else:
            system_instruction = SystemMessage(
                content=f"You are a structured research assistant. {schema_rule}"
            )
            formatted_msgs = [system_instruction] + base_messages

        start_time = time.perf_counter()
        try:
            structured_client = client.with_structured_output(schema, method="json_schema", include_raw=True)
            result = await structured_client.ainvoke(formatted_msgs)
            latency_ms = (time.perf_counter() - start_time) * 1000.0

            raw_resp = result.get("raw")
            parsed_data = result.get("parsed")
            parsing_error = result.get("parsing_error")

            if parsing_error or parsed_data is None:
                raise LLMServiceError(f"Failed to parse structured output into {schema.__name__}: {parsing_error}")

            usage = self._extract_usage(raw_resp, model_name)
            finish_reason = getattr(raw_resp, "response_metadata", {}).get("finish_reason")

            logger.info(
                f"[LLM Structured] Model: {model_name} | Schema: {schema.__name__} | Latency: {latency_ms:.1f}ms | Tokens: {usage.total_tokens}"
            )

            return LLMStructuredResult(
                parsed=parsed_data,
                model=model_name,
                usage=usage,
                latency_ms=round(latency_ms, 2),
                finish_reason=finish_reason,
            )
        except Exception as e:
            fallback_model = self._get_failover_model(model_name)
            if fallback_model:
                logger.warning(f"[LLM Structured Failover] {model_name} failed ({e}); failing over to {fallback_model}")
                try:
                    fb_client = self.get_client(role=fallback_model, temperature=temperature, max_retries=max_retries, timeout=timeout)
                    fb_structured = fb_client.with_structured_output(schema, method="json_schema", include_raw=True)
                    fb_start = time.perf_counter()
                    fb_res = await fb_structured.ainvoke(formatted_msgs)
                    fb_latency = (time.perf_counter() - fb_start) * 1000.0
                    fb_raw = fb_res.get("raw")
                    fb_parsed = fb_res.get("parsed")
                    if fb_parsed is not None and not fb_res.get("parsing_error"):
                        fb_usage = self._extract_usage(fb_raw, fallback_model)
                        fb_finish = getattr(fb_raw, "response_metadata", {}).get("finish_reason")
                        return LLMStructuredResult(
                            parsed=fb_parsed,
                            model=fallback_model,
                            usage=fb_usage,
                            latency_ms=round(fb_latency, 2),
                            finish_reason=fb_finish,
                        )
                except Exception as fb_err:
                    logger.error(f"[LLM Structured Failover Error] {fallback_model} also failed: {fb_err}")
            latency_ms = (time.perf_counter() - start_time) * 1000.0
            logger.error(f"[LLM Structured Error] Model: {model_name} | Schema: {schema.__name__} | Latency: {latency_ms:.1f}ms | Error: {e}")
            raise LLMServiceError(f"Structured LLM invocation failed: {e}") from e


# Global service instance
llm_service = LLMService()
